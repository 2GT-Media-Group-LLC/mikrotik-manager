/**
 * The New client alert (#549): a client turning up in a site for the first
 * time, reported once, by the devices the rule is limited to (or any device).
 *
 * client_macs_seen holds every MAC each site has had and when it first turned
 * up. Each device's poll records the MACs it sees for the first time, whatever
 * the rule says, so the first sighting is known even when it was a device the
 * rule leaves out: a phone joins an access point, and the router chosen for
 * the alert sees it a poll later. A chosen device reports a MAC whose first
 * sighting is under an hour old and not yet settled, and settles it in the
 * same statement, so two devices can't both report it and a restart can't
 * report it again. Anything older than an hour was known before.
 *
 * A device's first poll of clients settles what it sees without reporting it:
 * otherwise adding a device, or a site, would report everything on it.
 */
import { query } from '../config/database';
import { alertService } from './AlertService';
import { INFRA_MAC } from '../utils/clientPorts';
import { lookupVendor } from '../utils/oui';
import { logSafe } from '../utils/logSafe';

/** More than this in one poll goes out as one alert, not one each. */
const MAX_SEPARATE = 10;

export interface NewClient {
  mac: string;
  name: string | null;
  ip: string | null;
  iface: string | null;
}

/** Whether the rule covers this device: no list means every device. */
export function ruleCoversDevice(deviceIds: number[] | null | undefined, deviceId: number): boolean {
  return !deviceIds || deviceIds.length === 0 || deviceIds.includes(deviceId);
}

/**
 * Record the MACs this device has just seen for the first time, and return
 * the ones it should report as new clients (settled as reported).
 */
export async function newClientsFor(deviceId: number, macs: string[], firstPoll: boolean): Promise<NewClient[]> {
  if (macs.length === 0) return [];
  const lower = [...new Set(macs.map((m) => m.toLowerCase()))];
  const site = (await query<{ site_id: number }>(
    `SELECT COALESCE(site_id, 0) AS site_id FROM devices WHERE id = $1`, [deviceId],
  ))[0];
  if (!site) return [];

  await query(
    `INSERT INTO client_macs_seen (site_id, mac, settled_at)
     SELECT $1, m, CASE WHEN $3 THEN NOW() END FROM unnest($2::text[]) AS m
     ON CONFLICT (site_id, mac) DO UPDATE SET settled_at = COALESCE(client_macs_seen.settled_at, NOW())
       WHERE $3`,
    [site.site_id, lower, firstPoll],
  );
  if (firstPoll) return [];

  const rule = await alertService.getRule('client_new');
  if (!rule?.enabled || !ruleCoversDevice(rule.device_ids, deviceId)) return [];

  const settled = await query<{ mac: string }>(
    `UPDATE client_macs_seen SET settled_at = NOW()
      WHERE site_id = $1 AND mac = ANY($2::text[])
        AND settled_at IS NULL AND first_seen > NOW() - INTERVAL '1 hour'
      RETURNING mac`,
    [site.site_id, lower],
  );
  if (settled.length === 0) return [];

  // Leave out network gear (the Clients list hides it too), and name the rest
  // from the site's other sightings: the access point that sees a phone first
  // has no hostname for it, the router's DHCP server does.
  return query<NewClient>(
    `SELECT LOWER(c.mac_address) AS mac,
            COALESCE(
              (SELECT NULLIF(o.custom_name, '') FROM clients o JOIN devices od ON od.id = o.device_id
                WHERE LOWER(o.mac_address) = LOWER(c.mac_address) AND COALESCE(od.site_id, 0) = $3
                  AND COALESCE(o.custom_name, '') <> '' LIMIT 1),
              NULLIF(c.hostname, ''),
              (SELECT o.hostname FROM clients o JOIN devices od ON od.id = o.device_id
                WHERE LOWER(o.mac_address) = LOWER(c.mac_address) AND COALESCE(od.site_id, 0) = $3
                  AND COALESCE(o.hostname, '') <> '' ORDER BY o.last_seen DESC NULLS LAST LIMIT 1)) AS name,
            COALESCE(NULLIF(c.ip_address, ''),
              (SELECT o.ip_address FROM clients o JOIN devices od ON od.id = o.device_id
                WHERE LOWER(o.mac_address) = LOWER(c.mac_address) AND COALESCE(od.site_id, 0) = $3
                  AND COALESCE(o.ip_address, '') <> '' ORDER BY o.last_seen DESC NULLS LAST LIMIT 1)) AS ip,
            NULLIF(c.interface_name, '') AS iface
       FROM clients c
      WHERE c.device_id = $1 AND LOWER(c.mac_address) = ANY($2::text[]) AND NOT ${INFRA_MAC}
      ORDER BY 1`,
    [deviceId, settled.map((r) => r.mac), site.site_id],
  );
}

/** How a client reads in an alert: its name, else its vendor, and its MAC. */
export function describeClient(c: NewClient): string {
  const vendor = c.name ? '' : lookupVendor(c.mac);
  const label = c.name || vendor;
  const mac = c.mac.toUpperCase();
  return `${label ? `${label} (${mac})` : mac}${c.ip ? `, ${c.ip}` : ''}${c.iface ? ` on ${c.iface}` : ''}`;
}

/** Report the new clients a device has just seen; a failure costs only the alert. */
export async function alertNewClients(deviceId: number, deviceName: string, macs: string[], firstPoll: boolean): Promise<void> {
  try {
    const fresh = await newClientsFor(deviceId, macs, firstPoll);
    if (fresh.length === 0) return;
    if (fresh.length <= MAX_SEPARATE) {
      for (const c of fresh) {
        await alertService.dispatch('client_new', `New client on ${deviceName}: ${describeClient(c)}`, {
          deviceId, deviceName, cooldownKey: `client_new:${deviceId}:${c.mac}`,
        });
      }
      return;
    }
    const lines = fresh.slice(0, MAX_SEPARATE).map(describeClient);
    await alertService.dispatch('client_new',
      `${fresh.length} new clients on ${deviceName}: ${lines.join('; ')}; and ${fresh.length - MAX_SEPARATE} more`,
      { deviceId, deviceName, cooldownKey: `client_new:${deviceId}:batch:${Date.now()}` });
  } catch (err) {
    console.warn(`[${logSafe(deviceName)}] New client alert check failed: ${logSafe((err as Error).message)}`);
  }
}
