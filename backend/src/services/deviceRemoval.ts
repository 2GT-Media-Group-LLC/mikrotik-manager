/**
 * Removing a device from the manager: one way, for Delete on its page and for
 * a device another step made and takes back (a remote site's router that
 * couldn't be linked, #567). What hangs off the device goes with it (ON DELETE
 * CASCADE / SET NULL); the poller finds it gone on its next pass. Its zone
 * setup is kept by serial number, to have back if it's added again (#713).
 */
import type { PoolClient } from 'pg';
import { query } from '../config/database';

/** A remote site connects through the device, so its peer would be left on it (#567). */
export class RemoteSiteHubError extends Error {
  constructor() {
    super('A remote site connects through this device. Remove it first.');
    this.name = 'RemoteSiteHubError';
  }
}

/**
 * Remove a device. False when there was none; RemoteSiteHubError when a
 * remote site connects through it. `run` is the transaction to remove it in,
 * when there is one.
 */
export async function removeDevice(id: number | string, run?: Pick<PoolClient, 'query'>): Promise<boolean> {
  // One statement, so a removal that's refused keeps nothing.
  const sql = `
    WITH old AS (DELETE FROM firewall_zone_kept WHERE removed_at < NOW() - INTERVAL '1 year'
               AND serial_number NOT IN (SELECT COALESCE(serial_number, '') FROM devices WHERE id = $1)),
    kept AS (
      INSERT INTO firewall_zone_kept (serial_number, device_name, config, desired, desired_v6, interface_zones, applied_at, applied_by, site_id)
      SELECT d.serial_number, d.name, z.config, z.desired, z.desired_v6, z.interface_zones, z.applied_at, z.applied_by, d.site_id
        FROM firewall_zone_configs z JOIN devices d ON d.id = z.device_id
       WHERE d.id = $1 AND z.enabled AND COALESCE(d.serial_number, '') <> ''
      ON CONFLICT (serial_number) DO UPDATE SET device_name = EXCLUDED.device_name, config = EXCLUDED.config, desired = EXCLUDED.desired,
        desired_v6 = EXCLUDED.desired_v6, interface_zones = EXCLUDED.interface_zones, applied_at = EXCLUDED.applied_at,
        applied_by = EXCLUDED.applied_by, site_id = EXCLUDED.site_id, removed_at = NOW())
    DELETE FROM devices WHERE id = $1 RETURNING id`;
  try {
    const rows = run ? (await run.query(sql, [id])).rows : await query(sql, [id]);
    return rows.length > 0;
  } catch (err) {
    // Only the hub's own refusal means that; any other table's is its own error.
    const e = err as { code?: string; constraint?: string };
    if (e.code === '23503' && e.constraint === 'remote_sites_hub_device_id_fkey') throw new RemoteSiteHubError();
    throw err;
  }
}
