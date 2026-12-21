/**
 * Who hears about a device going offline (#442).
 *
 * Devices that are down on purpose right now: rebooted by the manager
 * (the Reboot button, a RouterBOOT upgrade, a firmware rollout), in a running
 * rollout, in a maintenance window, or behind a device the manager is
 * rebooting or upgrading (#674). Their going offline isn't alerted, and
 * isn't counted as part of a site going quiet; if one is still down once the
 * reason has passed, it alerts then.
 */
import { query } from '../config/database';
import { isSiteOutage, SITE_OUTAGE_WINDOW_SEC } from '../utils/pollFailures';
import { PLANNED_REBOOT_MIN } from '../utils/plannedDowntime';
import { plannedReasons } from './plannedDowntime';

export { PLANNED_REBOOT_MIN };

/**
 * Note that the manager is about to reboot a device. `minutes` is how long it
 * may be gone: longer for an update that downloads first.
 */
export async function expectReboot(deviceId: number, minutes: number = PLANNED_REBOOT_MIN): Promise<void> {
  if (!deviceId) return;
  try {
    await query(
      `UPDATE devices SET reboot_expected_until = NOW() + make_interval(mins => $2) WHERE id = $1`,
      [deviceId, minutes]);
  } catch { /* the reboot then alerts, as before */ }
}

/**
 * The reason each of these devices is down on purpose; absent when it isn't.
 * Also when MikroMan is rebooting or upgrading the device it is behind, or,
 * with no way up known, another device in its site (#674).
 */
export async function plannedOutages(deviceIds: number[]): Promise<Map<number, string>> {
  const reasons = await plannedReasons(deviceIds).catch(() => new Map());
  return new Map([...reasons].map(([id, p]) => [id, p.reason]));
}

/**
 * Most of a site failing within a couple of minutes: the path to the site,
 * its uplink, or the manager, not every device at once. Leaves out devices
 * already down before then, devices down on purpose, and ones that aren't
 * polled or never answered. Null when it isn't that.
 */
export async function siteGoingQuiet(siteId: number | null): Promise<{ name: string | null; failing: number; total: number } | null> {
  const rows = await query<{ id: number; failing: boolean; site_name: string | null }>(
    `SELECT d.id, (d.poll_failures > 0 AND d.last_poll_failure_at > NOW() - make_interval(secs => $2)) AS failing,
            s.name AS site_name
       FROM devices d LEFT JOIN sites s ON s.id = d.site_id
      WHERE d.site_id IS NOT DISTINCT FROM $1 AND NOT d.intermittent
        AND d.status NOT IN ('disabled', 'unknown')
        AND NOT EXISTS (
          SELECT 1 FROM device_availability a
           WHERE a.device_id = d.id AND a.came_back_online_at IS NULL
             AND a.went_offline_at < NOW() - make_interval(secs => $2))`,
    [siteId, SITE_OUTAGE_WINDOW_SEC]).catch(() => []);
  const planned = await plannedOutages(rows.map((r) => r.id));
  const counted = rows.filter((r) => !planned.has(r.id));
  const failing = counted.filter((r) => r.failing).length;
  return isSiteOutage(failing, counted.length) ? { name: rows[0]?.site_name ?? null, failing, total: counted.length } : null;
}
