/**
 * Names for local addresses in traffic views (#649). A managed device's own
 * address is named after the device; a client's after the client (its custom
 * name, hostname or vendor, as the Clients page shows it).
 *
 * Each address is looked up only in the sites it was seen in: another site
 * can use the same private range. Callers pass the sites of the rows they
 * show, which are already inside the user's scope, so no other site's names
 * can come back.
 */
import { query } from '../config/database';
import { canonicalIp, deviceAddresses } from '../services/netflow/attribution';

export interface LocalName {
  name: string;
  kind: 'device' | 'client';
  /** The client's MAC, to link to its page. */
  mac?: string;
  /** The device's id, to link to its page. */
  device_id?: number;
}

interface DeviceRow { id: number; name: string; site_id: number; ip_address: string; ip_addresses_jsonb: { address: string }[] | null }
interface ClientRow { site_id: number; ip_address: string; mac: string; custom_name: string | null; hostname: string | null; vendor: string | null }

/** The best name for a client, as the Clients page picks it. */
export const clientLabel = (c: Pick<ClientRow, 'custom_name' | 'hostname' | 'vendor' | 'mac'>): string =>
  c.custom_name || c.hostname || c.vendor || c.mac;

/**
 * Pure part: the name for each address, from the devices and clients of its
 * sites. A device's address wins over a client holding it (a router's LAN
 * address), and among devices in a site the lowest id.
 */
export function pickLocalNames(wanted: { remote: string; sites: number[] }[], devices: DeviceRow[], clients: ClientRow[]): Map<string, LocalName> {
  const deviceBy = new Map<string, DeviceRow>();
  for (const d of [...devices].sort((a, b) => a.id - b.id)) {
    for (const ip of deviceAddresses(d)) {
      const key = `${d.site_id}|${ip}`;
      if (!deviceBy.has(key)) deviceBy.set(key, d);
    }
  }
  const clientBy = new Map<string, ClientRow>();
  for (const c of clients) {
    const key = `${c.site_id}|${canonicalIp(c.ip_address)}`;
    if (!clientBy.has(key)) clientBy.set(key, c);
  }
  const out = new Map<string, LocalName>();
  for (const { remote, sites } of wanted) {
    const ip = canonicalIp(remote);
    for (const site of sites) {
      const d = deviceBy.get(`${site}|${ip}`);
      if (d) { out.set(remote, { name: d.name, kind: 'device', device_id: d.id }); break; }
      const c = clientBy.get(`${site}|${ip}`);
      if (c) { out.set(remote, { name: clientLabel(c), kind: 'client', mac: c.mac }); break; }
    }
  }
  return out;
}

/** Names for local addresses, each looked up in the sites given with it (0: no site). */
export async function localNames(wanted: { remote: string; sites: number[] }[]): Promise<Map<string, LocalName>> {
  const list = wanted.filter((w) => w.remote && w.sites.length > 0);
  if (list.length === 0) return new Map();
  const remotes = [...new Set(list.map((w) => w.remote))];
  const sites = [...new Set(list.flatMap((w) => w.sites))];
  const [devices, clients] = await Promise.all([
    query<DeviceRow>(
      `SELECT id, name, COALESCE(site_id, 0) AS site_id, ip_address, ip_addresses_jsonb
         FROM devices WHERE COALESCE(site_id, 0) = ANY($1::int[])`, [sites]),
    // The newest holder of each address in each site (DHCP reuse), named from
    // any of its rows in that site: only the router's row has the DHCP hostname.
    query<ClientRow>(
      `WITH holder AS (
         SELECT DISTINCT ON (COALESCE(d.site_id, 0), c.ip_address)
                COALESCE(d.site_id, 0) AS site_id, c.ip_address, LOWER(c.mac_address) AS mac
           FROM clients c JOIN devices d ON d.id = c.device_id
          WHERE c.ip_address = ANY($1::text[]) AND COALESCE(d.site_id, 0) = ANY($2::int[])
          ORDER BY COALESCE(d.site_id, 0), c.ip_address, c.last_seen DESC NULLS LAST
       )
       SELECT h.site_id, h.ip_address, h.mac,
              (array_agg(c.custom_name ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.custom_name, '') <> ''))[1] AS custom_name,
              (array_agg(c.hostname ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.hostname, '') <> ''))[1] AS hostname,
              (array_agg(c.vendor ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.vendor, '') <> ''))[1] AS vendor
         FROM holder h
         JOIN clients c ON LOWER(c.mac_address) = h.mac
         JOIN devices d ON d.id = c.device_id AND COALESCE(d.site_id, 0) = h.site_id
        GROUP BY h.site_id, h.ip_address, h.mac`, [remotes, sites]),
  ]);
  return pickLocalNames(list, devices, clients);
}
