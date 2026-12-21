/**
 * Which uplink a router with WAN failover (#654) is on, read on each fast
 * poll from its default routes, with a short history of switchovers and the
 * wan_failover / wan_recovered alerts. The setup itself is routes/wanFailover.ts.
 *
 * Only routers with failover set up are read, so the rest of the fleet pays
 * nothing: the set of them is cached for half a minute.
 */
import { query } from '../config/database';
import { alertService } from './AlertService';
import { activeUplink, uplinkTransition, type UplinkState, type WfInput } from '../utils/wanFailover';
import { logSafe } from '../utils/logSafe';

interface FailoverRow { device_id: number; config: WfInput; state: UplinkState | null; uplink: 'main' | 'backup' | null }

/** Switchovers kept per router. */
export const HISTORY_KEEP = 50;
const CACHE_MS = 30_000;
let cache: { at: number; rows: Map<number, FailoverRow> } | null = null;

async function configured(): Promise<Map<number, FailoverRow>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = await query<FailoverRow>(`SELECT device_id, config, state, uplink FROM wan_failover`);
  cache = { at: Date.now(), rows: new Map(rows.map((r) => [Number(r.device_id), r])) };
  return cache.rows;
}

/** After setup, edit or removal, so the next poll sees it. */
export function invalidateWanFailoverCache(): void {
  cache = null;
}

/** What the poll needs of the collector: its default routes. */
export interface DefaultRouteReader {
  readDefaultRoutes(): Promise<{ routes: Record<string, string>[]; addresses: Record<string, string>[] }>;
}

/**
 * Record what the router is on now. Returns true when the uplink changed, so
 * the poller can tell the UI. Never throws: a failed read leaves the stored
 * state as it was.
 */
export async function checkWanFailover(collector: DefaultRouteReader, device: { id: number; name: string }): Promise<boolean> {
  let row: FailoverRow | undefined;
  try {
    row = (await configured()).get(Number(device.id));
  } catch {
    return false;
  }
  if (!row) return false;
  try {
    const { routes, addresses } = await collector.readDefaultRoutes();
    const { state, route } = activeUplink(routes, row.config, addresses);
    const t = uplinkTransition(row.uplink, state);
    const previous = row.state;
    const changed = state !== previous;
    const gateway = route?.gateway ?? null;
    await query(
      `UPDATE wan_failover SET state = $2, uplink = $3, checked_at = NOW(),
              state_since = CASE WHEN state IS DISTINCT FROM $2 THEN NOW() ELSE COALESCE(state_since, NOW()) END
        WHERE device_id = $1`,
      [device.id, state, t.uplink]);
    row.state = state;
    row.uplink = t.uplink;
    if (!changed) return false;
    await query(`INSERT INTO wan_failover_events (device_id, state, previous, gateway) VALUES ($1, $2, $3, $4)`,
      [device.id, state, previous, gateway]).catch(() => {});
    await query(
      `DELETE FROM wan_failover_events WHERE device_id = $1 AND id NOT IN (
         SELECT id FROM wan_failover_events WHERE device_id = $1 ORDER BY at DESC, id DESC LIMIT $2)`,
      [device.id, HISTORY_KEEP]).catch(() => {});
    if (t.event) {
      const message = t.event === 'wan_failover'
        ? `${device.name} switched to its backup uplink (${row.config.backupInterface}): the main uplink (${row.config.mainInterface}) stopped answering its probes.`
        : `${device.name} is back on its main uplink (${row.config.mainInterface}).`;
      await query(
        `INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), $2, 'manager,wan', $3)`,
        [device.id, t.event === 'wan_failover' ? 'warning' : 'info', message]).catch(() => {});
      alertService.dispatch(t.event, message, {
        deviceId: device.id,
        deviceName: device.name,
        details: JSON.stringify({ state, main_interface: row.config.mainInterface, backup_interface: row.config.backupInterface, gateway }),
      }).catch(() => {});
    }
    return true;
  } catch (err) {
    console.warn(`[wan-failover] couldn't read ${logSafe(device.name)}'s default routes: ${logSafe((err as Error).message)}`);
    return false;
  }
}
