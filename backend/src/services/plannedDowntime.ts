/**
 * Planned downtime in the outage history (#674).
 *
 * Which outages are planned, and why, is decided in utils/plannedDowntime.
 * This reads what that needs from the database, and records it on the
 * device_availability row: when the outage opens, while it lasts (a rollout
 * still working on the device keeps it planned), and when it closes.
 */
import { query } from '../config/database';
import type { MaintenanceWindowRow } from '../utils/maintenance';
import {
  classifyPlanned, PLANNED_CLOSE_GRACE_SEC, type PlannedDevice, type PlannedReason,
} from '../utils/plannedDowntime';

/** Rollout steps during which the device is expected to drop. */
const ROLLOUT_DOWN_STEPS = ['upgrading', 'rebooting', 'verifying'];

/** Why each of these devices is down on purpose right now; absent when it isn't. */
export async function plannedReasons(deviceIds: number[], now: Date = new Date()): Promise<Map<number, PlannedReason>> {
  if (!deviceIds.length) return new Map();
  const [rebooting, rollouts, windows, tz] = await Promise.all([
    query<{ id: number; until: string | Date }>(
      `SELECT id, reboot_expected_until AS until FROM devices WHERE reboot_expected_until > NOW()`).catch(() => []),
    // Started recently, so a rollout the manager died in the middle of doesn't hold it forever.
    query<{ device_id: number }>(
      `SELECT DISTINCT device_id FROM firmware_rollout_devices
        WHERE status = ANY($1::text[]) AND started_at > NOW() - INTERVAL '2 hours'`,
      [ROLLOUT_DOWN_STEPS]).catch(() => []),
    query<MaintenanceWindowRow>(`SELECT * FROM maintenance_windows WHERE active = true`).catch(() => []),
    query<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'app_timezone'`).catch(() => []),
  ]);
  const rebootUntil = new Map((rebooting ?? []).map((r) => [Number(r.id), new Date(r.until)]));
  const inRollout = new Set((rollouts ?? []).map((r) => Number(r.device_id)));
  // With something being rebooted or upgraded, the ways up and sites of the
  // rest matter; without, only the devices asked about.
  const anyBusy = rebootUntil.size > 0 || inRollout.size > 0;
  const rows = await query<{ id: number } & PlannedDevice>(
    `SELECT id, name, site_id, upstream_device_id FROM devices ${anyBusy ? '' : 'WHERE id = ANY($1::int[])'}`,
    anyBusy ? [] : [deviceIds]).catch(() => []);
  return classifyPlanned({
    deviceIds,
    now,
    timeZone: typeof tz?.[0]?.value === 'string' ? tz[0].value : 'UTC',
    windows: windows ?? [],
    devices: new Map((rows ?? []).map((r) => [Number(r.id), {
      name: r.name, site_id: r.site_id == null ? null : Number(r.site_id),
      upstream_device_id: r.upstream_device_id == null ? null : Number(r.upstream_device_id),
    }])),
    rebootUntil,
    inRollout,
  });
}

/** The reason a device is down on purpose now, or null; never throws. */
async function reasonNow(deviceId: number): Promise<PlannedReason | null> {
  try {
    return (await plannedReasons([deviceId])).get(deviceId) ?? null;
  } catch {
    return null;
  }
}

/** Open the outage of a device that just went offline, marked planned when it is. */
export async function openOutage(deviceId: number): Promise<PlannedReason | null> {
  const p = await reasonNow(deviceId);
  await query(
    `INSERT INTO device_availability (device_id, went_offline_at, planned_until, planned_kind, planned_reason, maintenance_window_id)
     VALUES ($1, NOW(), $2, $3, $4, $5)`,
    [deviceId, p?.until ?? null, p?.kind ?? null, p?.reason?.slice(0, 500) ?? null, p?.windowId ?? null]);
  return p;
}

/**
 * Keep an open planned outage's end in step while the reason lasts: a rollout
 * still working on the device, or a window made longer. Only while the planned
 * part hasn't lapsed: a window that opens on a device already down for
 * another reason doesn't make its earlier downtime planned.
 */
export async function extendPlannedOutage(deviceId: number): Promise<void> {
  const [open] = await query<{ id: number }>(
    `SELECT id FROM device_availability
      WHERE device_id = $1 AND came_back_online_at IS NULL AND planned_until IS NOT NULL
        AND planned_until >= NOW() - make_interval(secs => $2)
      ORDER BY went_offline_at DESC LIMIT 1`, [deviceId, PLANNED_CLOSE_GRACE_SEC]);
  if (!open) return;
  const p = await reasonNow(deviceId);
  if (!p) return;
  await query(`UPDATE device_availability SET planned_until = GREATEST(planned_until, $2) WHERE id = $1`, [open.id, p.until]);
}

/**
 * SET clause for closing an outage now: a planned part still running (or
 * ended within the grace, since a poll notices the device only at the next
 * poll) runs to the end, so the whole outage was planned.
 */
export const CLOSE_PLANNED_SQL =
  `planned_until = CASE WHEN planned_until IS NULL THEN NULL
                        WHEN planned_until >= NOW() - make_interval(secs => ${PLANNED_CLOSE_GRACE_SEC}) THEN NOW()
                        ELSE planned_until END`;
