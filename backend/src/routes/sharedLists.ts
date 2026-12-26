import { Router, type Request } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite, writableScope } from '../middleware/site';
import { pool, query, queryOne } from '../config/database';
import { siteList } from '../utils/siteScope';
import { strictId, strictIdList } from '../utils/siteAccess';
import { parseEntries, sharedListNameError, type SharedEntry, type SharedFamily } from '../utils/sharedLists';
import { entriesOf, planForDevice, startSharedSync, type SharedListRow } from '../services/sharedLists';

/**
 * Shared address lists (Security → Shared Address Lists, #709): lists kept
 * here and written to the chosen routers by services/sharedLists.ts.
 */
const router = Router();
router.use(requireAuth);

interface Input { name: string; family: SharedFamily; replaceOthers: boolean; notes: string | null; entries: SharedEntry[]; deviceIds: number[] }

function parseBody(b: Record<string, unknown>): Input | string {
  const name = String(b.name ?? '').trim();
  const nameErr = sharedListNameError(name);
  if (nameErr) return nameErr;
  const family: SharedFamily = b.family === 'ipv6' ? 'ipv6' : 'ipv4';
  const entries = parseEntries(b.entries, family);
  if (!entries.ok) return entries.error;
  const deviceIds = strictIdList(b.device_ids ?? []);
  if (!deviceIds) return 'device_ids must be device ids.';
  const notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 1000) : null;
  return { name, family, replaceOthers: b.replace_others === true, notes, entries: entries.entries, deviceIds: [...new Set(deviceIds)] };
}

type Dev = { id: number; site_id: number | null };
const devicesById = (ids: number[]) => query<Dev>(`SELECT id, site_id FROM devices WHERE id = ANY($1::int[])`, [ids]);

/** Why the caller may not write to these routers, if so. */
async function writeError(req: Request, ids: number[]): Promise<string | null> {
  if (!ids.length) return null;
  const rows = await devicesById(ids);
  if (rows.length !== new Set(ids).size) return 'One of those devices doesn\'t exist.';
  const allowed = siteList(writableScope(req));
  return allowed && rows.some((r) => r.site_id == null || !allowed.includes(r.site_id)) ? 'You can only change routers in sites you manage.' : null;
}

/** Whether the account may write to all of these, whatever site is picked at the top. */
async function writesEverywhere(req: Request, ids: number[]): Promise<boolean> {
  const roles = req.user?.siteRoles;
  if (!roles) return true;
  // A list on no router yet belongs to nobody's site.
  if (!ids.length) return false;
  const rows = await devicesById(ids);
  return rows.length === ids.length && rows.every((r) => r.site_id != null && ['admin', 'operator'].includes(roles[r.site_id]));
}

/** A list's routers in the caller's view, and those outside it. */
async function routersOf(req: Request, listId: number): Promise<{ inView: number[]; outside: number[] }> {
  const sites = siteList(activeSite(req));
  const rows = await query<{ device_id: number; site_id: number | null }>(
    `SELECT s.device_id, d.site_id FROM shared_address_list_devices s JOIN devices d ON d.id = s.device_id WHERE s.list_id = $1`, [listId]);
  const seen = (r: { site_id: number | null }) => !sites || (r.site_id != null && sites.includes(r.site_id));
  return { inView: rows.filter(seen).map((r) => r.device_id), outside: rows.filter((r) => !seen(r)).map((r) => r.device_id) };
}

const listRow = (id: number) => queryOne<SharedListRow>(`SELECT id, name, family, replace_others, notes FROM shared_address_lists WHERE id = $1`, [id]);

/** GET /api/shared-lists — the lists, their entries, and how each router in view is doing. */
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const [lists, entries, devices] = await Promise.all([
    query<SharedListRow & { updated_at: string }>(`SELECT id, name, family, replace_others, notes, updated_at FROM shared_address_lists ORDER BY lower(name), family`),
    query<SharedEntry & { list_id: number }>(`SELECT list_id, address, comment, disabled FROM shared_address_list_entries ORDER BY list_id, position`),
    query<{ list_id: number }>(
      `SELECT s.list_id, s.device_id, d.name AS device_name, d.status AS device_status, s.state, s.added, s.changed, s.removed, s.others, s.error, s.checked_at, s.synced_at
         FROM shared_address_list_devices s JOIN devices d ON d.id = s.device_id
        ${sites ? 'WHERE d.site_id = ANY($1::int[])' : ''} ORDER BY lower(d.name)`, sites ? [sites] : []),
  ]);
  // A site-scoped account sees the lists on its own routers, not the addresses other sites trust.
  const mine = req.user?.siteRoles ? new Set(devices.map((d) => d.list_id)) : null;
  res.json({
    lists: lists.filter((l) => !mine || mine.has(l.id)).map((l) => ({
      ...l, entries: entries.filter((e) => e.list_id === l.id).map(({ address, comment, disabled }) => ({ address, comment, disabled })),
    })),
    devices,
  });
});

/** POST /api/shared-lists/preview { id?, …the list } — what saving it would do on each router. Reads them live, writes nothing. */
router.post('/preview', requireWrite, async (req, res) => {
  const p = parseBody(req.body ?? {});
  if (typeof p === 'string') return res.status(400).json({ error: p });
  const id = req.body?.id != null ? strictId(req.body.id) : null;
  if (id != null && !(await listRow(id))) return res.status(404).json({ error: 'List not found' });
  const denied = await writeError(req, p.deviceIds);
  if (denied) return res.status(403).json({ error: denied });
  const list = { id, name: p.name, family: p.family, replace_others: p.replaceOthers };
  const out = [];
  for (let i = 0; i < p.deviceIds.length; i += 4) {
    out.push(...await Promise.all(p.deviceIds.slice(i, i + 4).map((d) => planForDevice(list, p.entries, d))));
  }
  return res.json({ devices: out });
});

async function store(id: number | null, p: Input): Promise<number> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const row = id == null
      ? await db.query(`INSERT INTO shared_address_lists (name, family, replace_others, notes) VALUES ($1, $2, $3, $4) RETURNING id`, [p.name, p.family, p.replaceOthers, p.notes])
      : await db.query(`UPDATE shared_address_lists SET replace_others = $2, notes = $3, updated_at = NOW() WHERE id = $1 RETURNING id`, [id, p.replaceOthers, p.notes]);
    const listId = row.rows[0].id as number;
    await db.query(`DELETE FROM shared_address_list_entries WHERE list_id = $1`, [listId]);
    await db.query(
      `INSERT INTO shared_address_list_entries (list_id, address, comment, disabled, position)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::boolean[], $5::int[])`,
      [listId, p.entries.map((e) => e.address), p.entries.map((e) => e.comment), p.entries.map((e) => e.disabled), p.entries.map((_, i) => i)]);
    await db.query('COMMIT');
    return listId;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

/** POST /api/shared-lists { name, family, entries, replace_others?, notes?, device_ids } — make one and write it. */
router.post('/', requireWrite, async (req, res) => {
  const p = parseBody(req.body ?? {});
  if (typeof p === 'string') return res.status(400).json({ error: p });
  if (req.user?.siteRoles && !p.deviceIds.length) return res.status(400).json({ error: 'Choose at least one router.' });
  const denied = await writeError(req, p.deviceIds);
  if (denied) return res.status(403).json({ error: denied });
  if (await queryOne(`SELECT 1 FROM geo_address_lists WHERE name = $1`, [p.name])) {
    return res.status(409).json({ error: `${p.name} is a Country & AS list. Give this one another name.` });
  }
  let id: number;
  try {
    id = await store(null, p);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: `There's already a shared ${p.family === 'ipv6' ? 'IPv6' : 'IPv4'} list called ${p.name}.` });
    throw err;
  }
  for (const d of p.deviceIds) await query(`INSERT INTO shared_address_list_devices (list_id, device_id) VALUES ($1, $2)`, [id, d]);
  startSharedSync(id);
  return res.status(201).json({ id });
});

/**
 * PUT /api/shared-lists/:id — change it. Routers taken off keep their entries,
 * as their own, unless remove_entries is true.
 */
router.put('/:id', requireWrite, async (req, res) => {
  const id = strictId(req.params.id);
  const cur = id ? await listRow(id) : null;
  if (!id || !cur) return res.status(404).json({ error: 'List not found' });
  const p = parseBody(req.body ?? {});
  if (typeof p === 'string') return res.status(400).json({ error: p });
  if (p.name !== cur.name || p.family !== cur.family) return res.status(400).json({ error: 'A list keeps its name and family, because firewall rules use it by name. Make a new one instead.' });
  const { inView, outside } = await routersOf(req, id);
  if (req.user?.siteRoles && !inView.length) return res.status(404).json({ error: 'List not found' });
  const before = await entriesOf(id);
  const defChanged = cur.replace_others !== p.replaceOthers || (cur.notes ?? null) !== p.notes || JSON.stringify(before) !== JSON.stringify(p.entries);
  const added = p.deviceIds.filter((d) => !inView.includes(d) && !outside.includes(d));
  const taken = inView.filter((d) => !p.deviceIds.includes(d));
  const denied = await writeError(req, [...added, ...taken]);
  if (denied) return res.status(403).json({ error: denied });
  // The entries go to every router the list is on, not only the ones in view.
  if (defChanged && !(await writesEverywhere(req, [...new Set([...inView, ...outside, ...added])]))) {
    return res.status(403).json({ error: 'This list is also on routers you can\'t change, so its entries can only be changed by someone who manages all of them. You can still add your routers to it or take them off.' });
  }
  if (defChanged) await store(id, p);
  // Only the routers in view: one outside it that is waiting to be taken off isn't put back.
  for (const d of p.deviceIds.filter((x) => !outside.includes(x))) {
    await query(`INSERT INTO shared_address_list_devices (list_id, device_id) VALUES ($1, $2)
                 ON CONFLICT (list_id, device_id) DO UPDATE SET state = CASE WHEN shared_address_list_devices.state = 'removing' OR $3 THEN 'pending' ELSE shared_address_list_devices.state END`, [id, d, defChanged]);
  }
  if (defChanged && outside.length) await query(`UPDATE shared_address_list_devices SET state = 'pending' WHERE list_id = $1 AND device_id = ANY($2::int[]) AND state <> 'removing'`, [id, outside]);
  if (taken.length) await takeOff(id, taken, req.body?.remove_entries === true);
  startSharedSync(id, defChanged ? undefined : [...added, ...taken]);
  return res.json({ id });
});

/** Routers leaving a list: their entries become their own, or come off first. */
async function takeOff(listId: number, ids: number[], removeEntries: boolean): Promise<void> {
  if (removeEntries) await query(`UPDATE shared_address_list_devices SET state = 'removing' WHERE list_id = $1 AND device_id = ANY($2::int[])`, [listId, ids]);
  else await query(`DELETE FROM shared_address_list_devices WHERE list_id = $1 AND device_id = ANY($2::int[])`, [listId, ids]);
}

/** POST /api/shared-lists/:id/sync { device_id? } — write it now, to the routers in view. */
router.post('/:id/sync', requireWrite, async (req, res) => {
  const id = strictId(req.params.id);
  const { inView } = id ? await routersOf(req, id) : { inView: [] };
  if (!id || !inView.length) return res.status(404).json({ error: 'List not found, or it has no routers here' });
  const one = req.body?.device_id != null ? strictId(req.body.device_id) : null;
  const ids = req.body?.device_id != null ? inView.filter((d) => d === one) : inView;
  if (!ids.length) return res.status(404).json({ error: 'That router isn\'t on this list' });
  const denied = await writeError(req, ids);
  if (denied) return res.status(403).json({ error: denied });
  startSharedSync(id, ids);
  return res.status(202).json({ message: 'Syncing' });
});

/** DELETE /api/shared-lists/:id — stop sharing it. The routers keep their entries. */
router.delete('/:id', requireWrite, async (req, res) => {
  const id = strictId(req.params.id);
  const cur = id ? await listRow(id) : null;
  if (!id || !cur) return res.status(404).json({ error: 'List not found' });
  const { inView, outside } = await routersOf(req, id);
  if (req.user?.siteRoles && !inView.length) return res.status(404).json({ error: 'List not found' });
  const denied = await writeError(req, inView);
  if (denied) return res.status(403).json({ error: denied });
  if (outside.length) {
    if (!inView.length) return res.status(409).json({ error: `${cur.name} has no routers in this site. Pick All sites at the top to delete it.` });
    await takeOff(id, inView, false);
    return res.json({ partial: true, message: `${cur.name} is no longer shared with this site's routers, which keep the entries they have. It stays on ${outside.length} router${outside.length === 1 ? '' : 's'} in other sites.` });
  }
  await query(`DELETE FROM shared_address_lists WHERE id = $1`, [id]);
  return res.status(204).end();
});

export default router;
