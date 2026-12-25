/**
 * Country and AS address lists (#594): writing a list onto routers and keeping
 * it current. The ranges come from the IP-to-ASN database (utils/geoLists.ts);
 * each router gets only the difference from what it has, one entry at a time
 * over the API, in the background, with progress stored for the page.
 *
 * Pure address data can only cut the manager off one way: the manager reaches
 * the router from a public address that a firewall rule matches through this
 * list, and the change moves that address into or out of it. That is checked
 * first, and the sync refused when it would happen.
 */
import { query, queryOne } from '../config/database';
import { decrypt } from '../utils/crypto';
import { logSafe } from '../utils/logSafe';
import { usesApiTls } from '../utils/apiTls';
import { routeOf } from './jumpHosts';
import { RouterOSClient } from './mikrotik/RouterOSClient';
import { currentAsnTable, specialKind } from '../utils/asnDatabase';
import { managerAddressesFor } from '../utils/managerAddresses';
import {
  desiredEntries, planListSync, inEntries, entryKey, entryComment, listRoomProblem, MAX_ENTRIES, type ListKind, type ListFamily,
} from '../utils/geoLists';

export interface GeoListRow { id: number; name: string; kind: ListKind; codes: string[]; family: ListFamily; notes: string | null; deleting: boolean }

type DeviceRow = {
  id: number; name: string; ip_address: string; api_port: number; api_tls: boolean | null;
  api_username: string; api_password_encrypted: string; jump_host_id: number | null; status: string;
};

/** One router at a time per list and device; a second request while one runs is ignored. */
const running = new Set<string>();
const PROGRESS_EVERY = 200;

const MENU = { v4: '/ip/firewall/address-list', v6: '/ipv6/firewall/address-list' } as const;
const RULE_MENUS = { v4: ['/ip/firewall/filter', '/ip/firewall/raw'], v6: ['/ipv6/firewall/filter', '/ipv6/firewall/raw'] } as const;

async function setState(listId: number, deviceId: number, fields: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(fields);
  await query(
    `UPDATE geo_address_list_devices SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE list_id = $1 AND device_id = $2`,
    [listId, deviceId, ...keys.map((k) => fields[k])]);
}

/** The addresses this manager logs in from, as the router sees them: remembered, else its API sessions now. */
async function managerAddresses(c: RouterOSClient, d: DeviceRow): Promise<string[]> {
  const known = [...managerAddressesFor(d.id)];
  if (known.length) return known;
  const active = await c.execute('/user/active/print', { '.proplist': 'name,address,via' }).catch(() => [] as Record<string, string>[]);
  return active.filter((a) => a['via'] === 'api' && a['name'] === d.api_username && a['address']).map((a) => a['address']);
}

/** How a write ended, unless the row was marked for something else meanwhile. */
const settle = (listId: number, deviceId: number, state: 'done' | 'failed') => query(
  `UPDATE geo_address_list_devices SET state = $3 WHERE list_id = $1 AND device_id = $2 AND state = 'running'`, [listId, deviceId, state]);

/**
 * Bring one router in line with what its row asks for: the list written, or,
 * with the row 'removing' (the list or the router left the list), all of
 * MikroMan's entries taken off and the row dropped. A router taken off, put
 * back or given other countries while this runs is seen to before it ends.
 * Never throws: the row says what happened.
 */
export async function syncListOnDevice(listId: number, deviceId: number): Promise<void> {
  const key = `${listId}:${deviceId}`;
  if (running.has(key)) return;
  running.add(key);
  try {
    for (let i = 0; i < 3; i++) {
      const did = await syncOnce(listId, deviceId);
      const now = (await queryOne<{ state: string }>(
        `SELECT state FROM geo_address_list_devices WHERE list_id = $1 AND device_id = $2`, [listId, deviceId]))?.state;
      // Still 'removing' after a removal: it failed, and waits for the sweep.
      if (now !== 'pending' && !(now === 'removing' && did === 'write')) return;
    }
  } catch (err) {
    console.warn(`[geo-lists] list ${listId} on device ${deviceId}: ${logSafe((err as Error).message)}`);
  } finally {
    running.delete(key);
  }
}

async function syncOnce(listId: number, deviceId: number): Promise<'write' | 'remove'> {
  let remove = false;
  try {
    const list = await queryOne<GeoListRow>(`SELECT id, name, kind, codes, family, notes, deleting FROM geo_address_lists WHERE id = $1`, [listId]);
    const d = await queryOne<DeviceRow>(
      `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id, status FROM devices WHERE id = $1`, [deviceId]);
    const row = await queryOne<{ state: string }>(`SELECT state FROM geo_address_list_devices WHERE list_id = $1 AND device_id = $2`, [listId, deviceId]);
    if (!list || !d || !row) return 'write';
    // Nothing is written for a list being deleted, whatever its row says.
    remove = row.state === 'removing' || list.deleting;
    if (remove) {
      await setState(listId, deviceId, { ...(list.deleting ? { state: 'removing' } : {}), started_at: new Date(), progress: 0, total: null, error: null });
    } else {
      await query(
        `UPDATE geo_address_list_devices SET state = 'running', started_at = NOW(), progress = 0, total = NULL, error = NULL
          WHERE list_id = $1 AND device_id = $2 AND state <> 'removing'`, [listId, deviceId]);
    }
    let desired = { v4: [] as string[], v6: [] as string[] };
    if (!remove) {
      const table = currentAsnTable();
      if (!table) throw new Error('The IP-to-ASN database isn\'t loaded yet. Try again in a minute.');
      desired = desiredEntries(table, list.kind, list.codes, list.family);
      if (desired.v4.length + desired.v6.length > MAX_ENTRIES) {
        throw new Error(`That's ${desired.v4.length + desired.v6.length} entries, more than the ${MAX_ENTRIES} a router should hold in one list. Choose fewer countries or networks.`);
      }
    }
    const c = new RouterOSClient(d.ip_address, d.api_port, d.api_username, decrypt(d.api_password_encrypted), 15_000, 60_000, usesApiTls(d), routeOf(d));
    try {
      await c.connect();
      // A family the list doesn't cover still has its old entries taken off (the family changed).
      const fams = (['v4', 'v6'] as const);
      const plans = { v4: { add: [] as string[], remove: [] as string[], relabel: [] as string[] }, v6: { add: [] as string[], remove: [] as string[], relabel: [] as string[] } };
      const comment = entryComment(list.notes);
      const currentOf = { v4: [] as Record<string, string>[], v6: [] as Record<string, string>[] };
      for (const f of fams) {
        // No IPv6 package: nothing to read, and nothing can be written there.
        const rows = await c.execute(`${MENU[f]}/print`, { '.proplist': '.id,address,comment,dynamic' }, [`?list=${list.name}`])
          .catch((e) => { if (f === 'v6' && !desired.v6.length) return [] as Record<string, string>[]; throw e; });
        currentOf[f] = rows;
        plans[f] = planListSync(rows, desired[f], comment);
      }

      // The lockout check: only a public manager address matters, since the
      // database holds only public ranges, and only where a rule uses the list.
      for (const f of fams) {
        if (!plans[f].add.length && !plans[f].remove.length) continue;
        const mine = (await managerAddresses(c, d)).filter((ip) => (f === 'v6') === ip.includes(':') && specialKind(ip) === null);
        if (!mine.length) continue;
        const rules: Record<string, string>[] = [];
        for (const m of RULE_MENUS[f]) {
          rules.push(...await c.execute(`${m}/print`, { '.proplist': 'src-address-list,dst-address-list,disabled' }).catch(() => []));
        }
        const uses = rules.some((r) => r['disabled'] !== 'true'
          && [r['src-address-list'], r['dst-address-list']].some((l) => (l ?? '').replace(/^!/, '') === list.name));
        if (!uses) continue;
        const removed = new Set(plans[f].remove);
        const before = currentOf[f].filter((r) => r['disabled'] !== 'true').map((r) => entryKey(r['address'] ?? ''));
        const after = [...currentOf[f].filter((r) => r['disabled'] !== 'true' && !removed.has(r['.id'])).map((r) => entryKey(r['address'] ?? '')), ...plans[f].add];
        for (const ip of mine) {
          if (inEntries(ip, before) !== inEntries(ip, after)) {
            throw new Error(`MikroMan reaches ${d.name} from ${ip}, which this change would move ${inEntries(ip, after) ? 'into' : 'out of'} ${list.name}, and a firewall rule uses that list. Nothing was changed: it could cut MikroMan off. Add ${ip} to an exception before the rule, or reach the router another way.`);
          }
        }
      }

      // Room for it, before anything is written (#715).
      const count = (k: 'add' | 'remove' | 'relabel') => plans.v4[k].length + plans.v6[k].length;
      if (count('add') || count('relabel')) {
        const [resource] = await c.execute('/system/resource/print');
        const problem = listRoomProblem(resource, { add: count('add'), remove: count('remove'), relabel: count('relabel') }, comment);
        if (problem) throw new Error(`${d.name} doesn't have room for this list. ${problem} Nothing was changed. Choose fewer countries or networks, or take this router off the list.`);
      }

      const total = plans.v4.add.length + plans.v4.remove.length + plans.v4.relabel.length
        + plans.v6.add.length + plans.v6.remove.length + plans.v6.relabel.length;
      await setState(listId, deviceId, { total, progress: 0 });
      let done = 0; let added = 0; let removedN = 0;
      for (const f of fams) {
        const ids = plans[f].remove;
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100);
          await c.execute(`${MENU[f]}/remove`, { '.id': chunk.join(',') });
          removedN += chunk.length; done += chunk.length;
          await setState(listId, deviceId, { progress: done });
        }
        // The notes changed: the entries kept carry the new comment, 100 at a time.
        const relabel = plans[f].relabel;
        for (let i = 0; i < relabel.length; i += 100) {
          const chunk = relabel.slice(i, i + 100);
          await c.execute(`${MENU[f]}/set`, { '.id': chunk.join(','), comment });
          done += chunk.length;
          await setState(listId, deviceId, { progress: done });
        }
        for (const address of plans[f].add) {
          try {
            await c.execute(`${MENU[f]}/add`, { list: list.name, address, comment });
            added++;
          } catch (e) {
            // Already there (a dynamic or disabled entry the plan didn't count): fine.
            if (!/already have/i.test((e as Error).message)) throw e;
          }
          done++;
          if (done % PROGRESS_EVERY === 0) await setState(listId, deviceId, { progress: done });
        }
      }
      if (remove) {
        // Put back on the list meanwhile: the row stays, and is written next.
        await query(`DELETE FROM geo_address_list_devices WHERE list_id = $1 AND device_id = $2 AND state = 'removing'`, [listId, deviceId]);
      } else {
        await setState(listId, deviceId, {
          progress: done, entries: desired.v4.length + desired.v6.length, added, removed: removedN, synced_at: new Date(), error: null,
        });
        await settle(listId, deviceId, 'done');
      }
      if (total) console.log(`[geo-lists] ${logSafe(list.name)} on ${logSafe(d.name)}: ${added} added, ${removedN} removed`);
    } finally {
      c.disconnect();
    }
  } catch (err) {
    await setState(listId, deviceId, { error: ((err as Error).message || 'Failed').slice(0, 500) }).catch(() => {});
    // One being taken off stays marked so: 'failed' would have it written again.
    if (!remove) await settle(listId, deviceId, 'failed').catch(() => {});
    console.warn(`[geo-lists] list ${listId} on device ${deviceId}: ${logSafe((err as Error).message)}`);
  }
  return remove ? 'remove' : 'write';
}

/** A list being deleted goes once its routers are clear. */
const dropCleared = (listId: number | null) => query(
  `DELETE FROM geo_address_lists l WHERE ($1::int IS NULL OR l.id = $1) AND l.deleting
      AND NOT EXISTS (SELECT 1 FROM geo_address_list_devices g WHERE g.list_id = l.id)`, [listId]).catch(() => {});

/** Every router of a list (or the ones given), one after another, in the background. */
export function startListSync(listId: number, deviceIds?: number[]): void {
  void (async () => {
    const rows = await query<{ device_id: number }>(
      `SELECT device_id FROM geo_address_list_devices WHERE list_id = $1 ${deviceIds ? 'AND device_id = ANY($2::int[])' : ''}`,
      deviceIds ? [listId, deviceIds] : [listId]);
    for (const r of rows) await syncListOnDevice(listId, r.device_id);
    await dropCleared(listId);
  })().catch((e) => console.warn(`[geo-lists] ${logSafe((e as Error).message)}`));
}

/**
 * Keep lists current: the database is refreshed weekly, so a list synced more
 * than a week ago, or before the copy in use was published, is synced again.
 * Routers that failed are tried again too, and those a restart cut short
 * ('running' with nothing running here).
 */
export async function resyncStaleLists(): Promise<void> {
  const table = currentAsnTable();
  if (!table) return;
  const rows = await query<{ list_id: number; device_id: number }>(
    `SELECT g.list_id, g.device_id FROM geo_address_list_devices g JOIN devices d ON d.id = g.device_id
      WHERE d.status = 'online' AND g.state IN ('done', 'failed', 'pending', 'running')
        AND (g.state <> 'done' OR g.synced_at IS NULL OR g.synced_at < NOW() - INTERVAL '7 days' OR g.synced_at < $1)`, [table.builtAt]).catch(() => []);
  for (const r of rows) await syncListOnDevice(r.list_id, r.device_id);
}

let sweeping = false;

/**
 * Finish the removals that couldn't be done when they were asked for: the
 * router was offline, or the manager restarted part-way.
 */
export async function sweepRemovals(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const rows = await query<{ list_id: number; device_id: number }>(
      `SELECT g.list_id, g.device_id FROM geo_address_list_devices g
         JOIN devices d ON d.id = g.device_id JOIN geo_address_lists l ON l.id = g.list_id
        WHERE d.status = 'online' AND (g.state = 'removing' OR l.deleting)`);
    for (const r of rows) await syncListOnDevice(r.list_id, r.device_id);
    await dropCleared(null);
  } finally {
    sweeping = false;
  }
}
