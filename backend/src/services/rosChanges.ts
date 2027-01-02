/**
 * When each device's RouterOS version last changed, and by whom (#755).
 *
 * Rollouts keep their own history. Everything else is noticed by whoever
 * stores a version just read from the device (the poll, the update check): it
 * hands over what was stored before, and a change is matched to what MikroMan
 * was asked to do. A rollout's device is often polled before the rollout has
 * verified it, or comes back only after it gave up; that is still the
 * rollout's upgrade, not one from outside.
 */
import { query } from '../config/database';
import { laterChange, rosChange, type LastRosChange, type RosReading } from '../utils/rosChange';

/** Who started a rollout: an account, or an API token (stored as its id below zero). */
const STARTED_BY = `COALESCE((SELECT u.username FROM users u WHERE u.id = r.created_by_user_id),
                             (SELECT 'token:' || t.name FROM api_tokens t WHERE t.id = -r.created_by_user_id))`;

/** An upgrade MikroMan started may land late (the device was away), but not weeks late. */
const LANDS_WITHIN = `INTERVAL '7 days'`;

/** An install of `version` was started from the device's page. */
export async function rosInstallStarted(deviceId: number, version: string, by: string | null): Promise<void> {
  await query(
    `INSERT INTO device_ros_changes (device_id, requested_version, requested_by, requested_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (device_id) DO UPDATE SET requested_version = $2, requested_by = $3, requested_at = NOW()`,
    [deviceId, version.slice(0, 30), by?.slice(0, 150) ?? null]
  ).catch((e) => console.warn(`[rosChanges] device ${deviceId}: ${(e as Error).message}`));
}

/** Record a change of version between what was stored and what was just read, if there is one. Never fails its caller. */
export async function noteRosVersion(deviceId: number, was: RosReading | undefined, now: RosReading): Promise<void> {
  const change = was ? rosChange(was, now) : null;
  if (!was || !change) return;
  try {
    const to = now.version!.slice(0, 30);
    // MikroMan only ever installs a newer version.
    const [asked] = change === 'upgrade' ? await query<{ source: 'rollout' | 'device'; by: string | null }>(
      `SELECT 'rollout' AS source, ${STARTED_BY} AS by, rd.started_at AS at
         FROM firmware_rollout_devices rd JOIN firmware_rollouts r ON r.id = rd.rollout_id
        WHERE rd.device_id = $1 AND r.kind = 'routeros' AND rd.to_version = $2 AND rd.from_version IS DISTINCT FROM rd.to_version
          AND rd.started_at > NOW() - ${LANDS_WITHIN}
       UNION ALL
       SELECT 'device', requested_by, requested_at FROM device_ros_changes
        WHERE device_id = $1 AND requested_version = $2 AND requested_at > NOW() - ${LANDS_WITHIN}
       ORDER BY at DESC LIMIT 1`, [deviceId, to]) : [];
    await query(
      `INSERT INTO device_ros_changes (device_id, change, from_version, to_version, changed_at, source, changed_by)
       VALUES ($1, $2, $3, $4, NOW(), $5, $6)
       ON CONFLICT (device_id) DO UPDATE SET change = $2, from_version = $3, to_version = $4, changed_at = NOW(), source = $5,
         changed_by = $6, requested_version = NULL, requested_by = NULL, requested_at = NULL`,
      [deviceId, change, was.version!.slice(0, 30), to, asked?.source ?? 'outside', asked?.by ?? null]);
  } catch (e) {
    console.warn(`[rosChanges] device ${deviceId}: ${(e as Error).message}`);
  }
}

/** Each device's last change of RouterOS version; a device with none known isn't there. */
export async function lastRosChanges(deviceIds: number[]): Promise<Map<number, LastRosChange>> {
  const [seen, rollouts] = await Promise.all([
    query<LastRosChange & { device_id: number }>(
      `SELECT device_id, change, from_version, to_version, changed_at AS at, source, changed_by AS by, NULL::int AS rollout_id
         FROM device_ros_changes WHERE change IS NOT NULL AND device_id = ANY($1::int[])`, [deviceIds]),
    query<LastRosChange & { device_id: number }>(
      `SELECT DISTINCT ON (rd.device_id) rd.device_id, 'upgrade' AS change, rd.from_version, rd.to_version,
              rd.finished_at AS at, 'rollout' AS source, ${STARTED_BY} AS by, r.id AS rollout_id
         FROM firmware_rollout_devices rd JOIN firmware_rollouts r ON r.id = rd.rollout_id
        WHERE rd.device_id = ANY($1::int[]) AND rd.status = 'success' AND r.kind = 'routeros' AND rd.finished_at IS NOT NULL
          AND rd.to_version IS NOT NULL AND rd.from_version IS DISTINCT FROM rd.to_version
        ORDER BY rd.device_id, rd.finished_at DESC`, [deviceIds]),
  ]);
  const bySeen = new Map(seen.map(({ device_id, ...c }) => [device_id, c]));
  const byRollout = new Map(rollouts.map(({ device_id, ...c }) => [device_id, c]));
  const out = new Map<number, LastRosChange>();
  for (const id of deviceIds) {
    const last = laterChange(bySeen.get(id), byRollout.get(id));
    if (last) out.set(id, last);
  }
  return out;
}
