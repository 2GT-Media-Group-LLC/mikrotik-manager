/**
 * Shared address lists (#709): writing a list kept in the manager to its
 * routers, one router at a time in the background. Each write is predicted by
 * Change Guard and runs with the router's own restore armed, as a change to an
 * address list by hand does: the manager may be let in by one of these lists.
 * Nobody is there to confirm past a warning, so a predicted lockout is refused
 * and waits for a person.
 */
import { query, queryOne } from '../config/database';
import { logSafe } from '../utils/logSafe';
import { managedOverIpv4 } from '../utils/firewallFamily';
import { DeviceCollector, type DeviceRow } from './mikrotik/DeviceCollector';
import { RouterOSTrapError } from './mikrotik/RouterOSClient';
import { captureSnapshot } from './changeGuard/pathModel';
import { analyzeChange, type PlannedChange } from './changeGuard/analyzeChange';
import { withSafeApply, GuardRequiredError, type GuardDevice } from './changeGuard/ChangeGuard';
import { PartialApplyRevertError } from './changeGuard/partialApply';
import { planSharedSync, planSize, type SharedEntry, type SharedFamily, type SharedPlan } from '../utils/sharedLists';

export interface SharedListRow { id: number; name: string; family: SharedFamily; replace_others: boolean; notes: string | null }

const running = new Set<string>();
const fam = (f: SharedFamily) => (f === 'ipv6' ? 'ipv6' as const : 'ip' as const);
const DRIFT_CHECK_MINUTES = 60;

/** A sync that waits for a person instead of being tried again. */
class Refused extends Error {}

async function setState(listId: number, deviceId: number, fields: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(fields);
  await query(
    `UPDATE shared_address_list_devices SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE list_id = $1 AND device_id = $2`,
    [listId, deviceId, ...keys.map((k) => fields[k])]);
}

export async function entriesOf(listId: number): Promise<SharedEntry[]> {
  return query<SharedEntry>(`SELECT address, comment, disabled FROM shared_address_list_entries WHERE list_id = $1 ORDER BY position`, [listId]);
}

const ofList = (rows: Record<string, string>[], name: string) => rows.filter((r) => r['list'] === name);

/** A read that failed must not pass for an empty list: everything would be added again, or look gone. */
async function readList(c: DeviceCollector, list: { name: string; family: SharedFamily }): Promise<Record<string, string>[]> {
  const menu = list.family === 'ipv6' ? '/ipv6/firewall/address-list' : '/ip/firewall/address-list';
  return ofList(await c.commandRunner().execute(`${menu}/print`, {}, [`?list=${list.name}`]), list.name);
}

function changesOf(list: { name: string }, plan: SharedPlan): PlannedChange[] {
  return [
    ...plan.add.map((e): PlannedChange => ({ kind: 'address-list.add', fields: { list: list.name, address: e.address, disabled: e.disabled ? 'yes' : 'no' } })),
    ...plan.set.map((s): PlannedChange => ({ kind: 'address-list.set', entryId: s.id, fields: s.fields })),
    ...plan.remove.map((r): PlannedChange => ({ kind: 'address-list.remove', entryId: r.id })),
  ];
}

export interface DevicePlan {
  device_id: number; device_name: string; error: string | null;
  add: string[]; change: string[]; remove: string[]; others: string[]; blocked: string[];
  /** Why the sync would be refused: it's predicted to cut the manager off. */
  lockout: string | null;
  /** What Change Guard couldn't rule out: it's written, with the router's own restore armed. */
  warning: string | null;
}

/** What a sync would do on one router, read live; nothing is written. */
export async function planForDevice(
  list: { id: number | null; name: string; family: SharedFamily; replace_others: boolean }, desired: SharedEntry[], deviceId: number,
): Promise<DevicePlan> {
  const d = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  const base: DevicePlan = { device_id: deviceId, device_name: d?.name ?? '', error: null, add: [], change: [], remove: [], others: [], blocked: [], lockout: null, warning: null };
  if (!d) return { ...base, error: 'Device not found' };
  const c = new DeviceCollector(d);
  try {
    await c.connect();
    const owned = list.id == null ? [] : (await queryOne<{ owned: string[] }>(
      `SELECT owned FROM shared_address_list_devices WHERE list_id = $1 AND device_id = $2`, [list.id, deviceId]))?.owned ?? [];
    const plan = planSharedSync(await readList(c, list), desired, owned, { family: list.family, replaceOthers: list.replace_others });
    let lockout: string | null = null;
    let warning: string | null = null;
    if (planSize(plan) && list.family === 'ipv4') {
      const device = d as unknown as GuardDevice;
      const v = analyzeChange(await captureSnapshot(device), device, { kind: 'batch', changes: changesOf(list, plan) });
      if (v.severity === 'critical') lockout = v.headline;
      else if (v.severity !== 'safe') warning = v.violations[0]?.detail ?? v.headline;
    }
    return { ...base, add: plan.add.map((e) => e.address), change: plan.set.map((s) => s.address), remove: plan.remove.map((r) => r.address), others: plan.others, blocked: plan.blocked, lockout, warning };
  } catch (err) {
    return { ...base, error: (err as Error).message };
  } finally {
    c.disconnect();
  }
}

/** One router at a time per list. A change saved while one runs marks the row again, and is written right after. */
export async function syncSharedList(listId: number, deviceId: number): Promise<void> {
  const k = `${listId}:${deviceId}`;
  if (running.has(k)) return;
  running.add(k);
  try {
    for (let i = 0; i < 3; i++) {
      await syncOnce(listId, deviceId);
      const now = await queryOne<{ state: string; error: string | null }>(`SELECT state, error FROM shared_address_list_devices WHERE list_id = $1 AND device_id = $2`, [listId, deviceId]);
      if (!now || now.error || (now.state !== 'pending' && now.state !== 'removing')) return;
    }
  } finally {
    running.delete(k);
  }
}

/** Bring one router's list in line; with its row 'removing', take the manager's entries off and drop the row. */
async function syncOnce(listId: number, deviceId: number): Promise<void> {
  let removing = false;
  try {
    const [list, d, row] = await Promise.all([
      queryOne<SharedListRow>(`SELECT id, name, family, replace_others, notes FROM shared_address_lists WHERE id = $1`, [listId]),
      queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]),
      queryOne<{ state: string; owned: string[] }>(`SELECT state, owned FROM shared_address_list_devices WHERE list_id = $1 AND device_id = $2`, [listId, deviceId]),
    ]);
    if (!list || !d || !row) return;
    removing = row.state === 'removing';
    const desired = removing ? null : await entriesOf(listId);
    if (!removing) {
      // Marked to come off since it was read: syncSharedList goes round again and takes it off.
      const mine = await query(
        `UPDATE shared_address_list_devices SET state = 'running', error = NULL
          WHERE list_id = $1 AND device_id = $2 AND state <> 'removing' RETURNING device_id`, [listId, deviceId]);
      if (!mine.length) return;
    }
    const c = new DeviceCollector(d);
    let plan: SharedPlan;
    try {
      await c.connect();
      plan = planSharedSync(await readList(c, list), desired, row.owned, { family: list.family, replaceOthers: list.replace_others });
      // Noted before they're written: if the router refuses one after others
      // landed, those are still this list's, and come off with it later. Not
      // undone through Change Guard, whose restore can reboot the router.
      if (plan.add.length) await setState(listId, deviceId, { owned: [...new Set([...row.owned, ...plan.add.map((e) => e.address)])] });
      if (planSize(plan)) await writePlan(c, d, list, plan);
    } finally {
      c.disconnect();
    }
    if (removing) {
      await query(`DELETE FROM shared_address_list_devices WHERE list_id = $1 AND device_id = $2`, [listId, deviceId]);
      return;
    }
    const held = new Set(plan.blocked);
    await setState(listId, deviceId, {
      owned: desired!.map((e) => e.address).filter((a) => !held.has(a)),
      added: plan.add.length, changed: plan.set.length, removed: plan.remove.length, others: plan.others.length,
      error: plan.blocked.length ? `Not added, because the router has ${plan.blocked.length === 1 ? 'it' : 'them'} as dynamic: ${plan.blocked.slice(0, 5).join(', ')}` : null,
      synced_at: new Date(), checked_at: new Date(),
    });
    await settle(listId, deviceId, 'done');
    if (planSize(plan)) console.log(`[shared-lists] ${logSafe(list.name)} on ${logSafe(d.name)}: ${plan.add.length} added, ${plan.set.length} changed, ${plan.remove.length} removed`);
  } catch (err) {
    // One the router refused would be refused again every five minutes: it waits for an edit or Sync.
    const waits = err instanceof Refused || err instanceof GuardRequiredError || err instanceof PartialApplyRevertError || err instanceof RouterOSTrapError;
    await setState(listId, deviceId, { error: ((err as Error).message || 'Failed').slice(0, 500), checked_at: new Date() }).catch(() => {});
    // One being taken off stays marked so; the next sweep tries again.
    if (!removing) await settle(listId, deviceId, waits ? 'refused' : 'failed').catch(() => {});
    console.warn(`[shared-lists] list ${listId} on device ${deviceId}: ${logSafe((err as Error).message)}`);
  }
}

/** How a sync ended, unless the row was marked for another meanwhile. */
const settle = (listId: number, deviceId: number, state: 'done' | 'failed' | 'refused') => query(
  `UPDATE shared_address_list_devices SET state = $3 WHERE list_id = $1 AND device_id = $2 AND state = 'running'`, [listId, deviceId, state]);

async function writePlan(c: DeviceCollector, d: DeviceRow, list: SharedListRow, plan: SharedPlan): Promise<void> {
  const device = d as unknown as GuardDevice;
  const changes = changesOf(list, plan);
  // Change Guard doesn't simulate the IPv6 firewall; the restore still covers it.
  let requireProtection = list.family === 'ipv6' && !managedOverIpv4(d.ip_address);
  const change: PlannedChange | undefined = list.family === 'ipv4' ? { kind: 'batch', changes } : undefined;
  if (change) {
    try {
      const v = analyzeChange(await captureSnapshot(device), device, change);
      if (v.severity === 'critical') throw new Refused(`Not written, because it could cut MikroMan off from this router. ${v.headline}`);
      if (v.severity !== 'safe') requireProtection = true;
    } catch (err) {
      if (err instanceof Refused) throw err;
      requireProtection = true;
    }
  }
  const f = fam(list.family);
  const outcome = await withSafeApply(device, {
    kind: list.family === 'ipv6' ? 'ipv6-address-list.shared' : 'address-list.shared',
    summary: `Shared list ${list.name}: ${plan.add.length} added, ${plan.set.length} changed, ${plan.remove.length} removed`,
    userId: null, requireProtection, timeoutSec: 120 + Math.ceil(planSize(plan) / 5),
  }, async () => {
    // What lets addresses in goes first, so nothing is briefly missing.
    for (const e of plan.add) {
      await c.addAddressListEntry({ list: list.name, address: e.address, ...(e.comment ? { comment: e.comment } : {}), ...(e.disabled ? { disabled: 'yes' } : {}) }, f);
    }
    for (const s of plan.set) await c.updateAddressListEntry(s.id, s.fields, f);
    for (const r of plan.remove) await c.removeAddressListEntry(r.id, f);
    return true;
  });
  if (outcome.autoReverting) throw new Refused('Contact with the router was lost after the change, so it is putting the list back as it was. Look at what the list is used for before syncing again.');
}

/** These routers of a list (or all), one after another, in the background. */
export function startSharedSync(listId: number, deviceIds?: number[]): void {
  void (async () => {
    const rows = await query<{ device_id: number }>(
      `SELECT device_id FROM shared_address_list_devices WHERE list_id = $1 ${deviceIds ? 'AND device_id = ANY($2::int[])' : ''} ORDER BY device_id`,
      deviceIds ? [listId, deviceIds] : [listId]);
    for (const r of rows) await syncSharedList(listId, r.device_id);
  })().catch((e) => console.warn(`[shared-lists] ${logSafe((e as Error).message)}`));
}

let sweeping = false;

/**
 * Write the routers that were waiting (offline when the list changed, or a
 * sync that failed), and look at the rest hourly: a list changed on the router
 * itself is reported, not put back, so somebody fixing something there by hand
 * isn't undone behind their back.
 */
export async function sweepSharedLists(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    // 'running' with nothing running here: the manager restarted part-way.
    const rows = await query<{ list_id: number; device_id: number; state: string }>(
      `SELECT s.list_id, s.device_id, s.state FROM shared_address_list_devices s JOIN devices d ON d.id = s.device_id
        WHERE d.status = 'online' AND (s.state IN ('pending', 'failed', 'removing', 'running')
           OR (s.state IN ('done', 'drifted') AND (s.checked_at IS NULL OR s.checked_at < NOW() - make_interval(mins => $1))))`, [DRIFT_CHECK_MINUTES]);
    for (const r of rows) {
      if (running.has(`${r.list_id}:${r.device_id}`)) continue;
      if (r.state !== 'done' && r.state !== 'drifted') { await syncSharedList(r.list_id, r.device_id); continue; }
      const list = await queryOne<SharedListRow>(`SELECT id, name, family, replace_others, notes FROM shared_address_lists WHERE id = $1`, [r.list_id]);
      if (list) await checkDrift(list, r.device_id);
    }
  } finally {
    sweeping = false;
  }
}

async function checkDrift(list: SharedListRow, deviceId: number): Promise<void> {
  const d = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  const row = await queryOne<{ owned: string[] }>(`SELECT owned FROM shared_address_list_devices WHERE list_id = $1 AND device_id = $2`, [list.id, deviceId]);
  if (!d || !row) return;
  const c = new DeviceCollector(d);
  try {
    await c.connect();
    const plan = planSharedSync(await readList(c, list), await entriesOf(list.id), row.owned, { family: list.family, replaceOthers: list.replace_others });
    const n = planSize(plan);
    // Only while it's still settled: an edit may have started a sync meanwhile.
    await query(
      `UPDATE shared_address_list_devices SET state = $3, error = $4, others = $5, checked_at = NOW()
        WHERE list_id = $1 AND device_id = $2 AND state IN ('done', 'drifted')`,
      [list.id, deviceId, n ? 'drifted' : 'done',
        n ? `Changed on the router: ${plan.add.length} missing, ${plan.set.length} different, ${plan.remove.length} extra. Sync to put the shared list back.` : null, plan.others.length]);
  } catch (err) {
    await setState(list.id, deviceId, { checked_at: new Date() }).catch(() => {});
    console.warn(`[shared-lists] checking ${logSafe(list.name)} on ${logSafe(d.name)}: ${logSafe((err as Error).message)}`);
  } finally {
    c.disconnect();
  }
}
