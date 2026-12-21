/**
 * Removing a device from the manager: one way, for Delete on its page and for
 * a device another step made and takes back (a remote site's router that
 * couldn't be linked, #567). What hangs off the device goes with it (ON DELETE
 * CASCADE / SET NULL); the poller finds it gone on its next pass.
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
  const sql = `DELETE FROM devices WHERE id = $1 RETURNING id`;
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
