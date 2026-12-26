import { Router, type Request } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite, writableScope } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteList } from '../utils/siteScope';
import { strictIdList } from '../utils/siteAccess';
import { currentAsnTable, asnStatus } from '../utils/asnDatabase';
import { listNameError, parseCodes, desiredEntries, entryStorageBytes, MAX_ENTRIES, type ListKind, type ListFamily } from '../utils/geoLists';
import { startListSync } from '../services/geoLists';

/**
 * Country and AS address lists (Security → Country & AS Lists, #594). A list
 * is a RouterOS address-list name, countries or AS numbers, and the routers
 * that get it; services/geoLists.ts writes it.
 */
const router = Router();
router.use(requireAuth);

const FAMILIES: ListFamily[] = ['ipv4', 'ipv6', 'both'];

/** Device ids the caller may write to, or why not. */
async function writableDevices(req: Request, ids: number[]): Promise<number[] | string> {
  if (!ids.length) return ids;
  const rows = await query<{ id: number; site_id: number | null }>(`SELECT id, site_id FROM devices WHERE id = ANY($1::int[])`, [ids]);
  if (rows.length !== ids.length) return 'One of those devices doesn\'t exist.';
  const allowed = siteList(writableScope(req));
  if (allowed && rows.some((r) => r.site_id == null || !allowed.includes(r.site_id))) return 'You can only change routers in sites you manage.';
  return ids;
}

/**
 * Whether the account may write to every one of these routers, whatever site
 * is picked at the top: a fleet operator or admin may, a site-scoped account
 * only where it's an operator or admin.
 */
async function writesEverywhere(req: Request, ids: number[]): Promise<boolean> {
  const roles = req.user?.siteRoles;
  if (!roles) return true;
  // A list on no router yet is the fleet's: prepared, and nobody's in particular.
  if (!ids.length) return false;
  const rows = await query<{ id: number; site_id: number | null }>(`SELECT id, site_id FROM devices WHERE id = ANY($1::int[])`, [ids]);
  return rows.length === ids.length && rows.every((r) => r.site_id != null && (roles[r.site_id] === 'admin' || roles[r.site_id] === 'operator'));
}

/**
 * A list's routers split by the caller's view (one site picked at the top, or
 * a site-scoped account): those in it, and how many are outside it (#639).
 */
async function routersInView(req: Request, listId: number): Promise<{ inView: number[]; outside: number }> {
  const sites = siteList(activeSite(req));
  const rows = await query<{ device_id: number; site_id: number | null }>(
    `SELECT g.device_id, d.site_id FROM geo_address_list_devices g JOIN devices d ON d.id = g.device_id WHERE g.list_id = $1`, [listId]);
  const seen = (r: { site_id: number | null }) => !sites || (r.site_id != null && sites.includes(r.site_id));
  return { inView: rows.filter(seen).map((r) => r.device_id), outside: rows.filter((r) => !seen(r)).length };
}

/** GET /api/geo-lists — every list and, for the routers in view, how each is doing. */
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const [lists, devices] = await Promise.all([
    query(`SELECT id, name, kind, codes, family, notes, deleting, updated_at FROM geo_address_lists ORDER BY lower(name)`),
    query(
      `SELECT g.list_id, g.device_id, d.name AS device_name, d.status AS device_status, g.state, g.entries, g.added, g.removed,
              g.progress, g.total, g.error, g.started_at, g.synced_at
         FROM geo_address_list_devices g JOIN devices d ON d.id = g.device_id
        ${sites ? 'WHERE d.site_id = ANY($1::int[])' : ''} ORDER BY lower(d.name)`, sites ? [sites] : []),
  ]);
  res.json({ lists, devices, asn: asnStatus() });
});

/** GET /api/geo-lists/countries — the countries the database has, with how many ranges, for the picker. */
router.get('/countries', (_req, res) => {
  const t = currentAsnTable();
  if (!t) return res.json({ countries: [], loaded: false });
  const count = new Map<string, number>();
  const add = (asn: number) => { const c = t.orgs.get(asn)?.country; if (c && /^[A-Z]{2}$/.test(c)) count.set(c, (count.get(c) ?? 0) + 1); };
  for (const a of t.v4Asn) add(a);
  for (const a of t.v6Asn) add(a);
  res.json({ loaded: true, countries: [...count].map(([code, ranges]) => ({ code, ranges })).sort((a, b) => a.code.localeCompare(b.code)) });
});

/** GET /api/geo-lists/asn?q= — networks by number or name, for the picker. */
router.get('/asn', (req, res) => {
  const t = currentAsnTable();
  const q = String(req.query.q ?? '').trim().toLowerCase().replace(/^as(?=\d)/, '');
  if (!t || q.length < 2) return res.json({ networks: [] });
  const out: { asn: number; org: string; country: string }[] = [];
  for (const [asn, o] of t.orgs) {
    if (String(asn) === q || String(asn).startsWith(q) || o.org.toLowerCase().includes(q)) out.push({ asn, org: o.org, country: o.country });
    if (out.length >= 50) break;
  }
  res.json({ networks: out.sort((a, b) => (String(a.asn) === q ? -1 : String(b.asn) === q ? 1 : a.asn - b.asn)) });
});

/** GET /api/geo-lists/preview?kind=&codes=&family= — how many entries a selection makes. */
router.get('/preview', (req, res) => {
  const kind = req.query.kind === 'asn' ? 'asn' : 'country';
  const codes = parseCodes(kind, req.query.codes);
  if (!codes.ok) return res.status(400).json({ error: codes.error });
  const family = FAMILIES.includes(req.query.family as ListFamily) ? req.query.family as ListFamily : 'ipv4';
  const t = currentAsnTable();
  if (!t) return res.status(503).json({ error: 'The IP-to-ASN database isn\'t loaded yet.' });
  const d = desiredEntries(t, kind, codes.codes, family);
  res.json({ v4: d.v4.length, v6: d.v6.length, sample: [...d.v4.slice(0, 5), ...d.v6.slice(0, 3)], max: MAX_ENTRIES,
    storage_bytes: (d.v4.length + d.v6.length) * entryStorageBytes() });
});

function parseBody(b: Record<string, unknown>): { name: string; kind: ListKind; codes: string[]; family: ListFamily; notes: string | null; deviceIds: number[] } | string {
  const name = String(b.name ?? '').trim();
  const nameErr = listNameError(name);
  if (nameErr) return nameErr;
  const kind: ListKind = b.kind === 'asn' ? 'asn' : 'country';
  const codes = parseCodes(kind, b.codes);
  if (!codes.ok) return codes.error;
  const family = FAMILIES.includes(b.family as ListFamily) ? b.family as ListFamily : 'ipv4';
  const deviceIds = strictIdList(b.device_ids ?? []);
  if (!deviceIds) return 'device_ids must be device ids.';
  const notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 1000) : null;
  return { name, kind, codes: codes.codes, family, notes, deviceIds: [...new Set(deviceIds)] };
}

/** Whether an edit changes what the list puts on its routers (its notes are the entries' comment). */
function definitionChanged(
  cur: { kind: string; codes: string[]; family: string; notes: string | null },
  p: { kind: string; codes: string[]; family: string; notes: string | null },
): boolean {
  const set = (c: string[]) => JSON.stringify([...new Set(c.map((x) => String(x).toUpperCase()))].sort());
  return cur.kind !== p.kind || cur.family !== p.family || (cur.notes ?? null) !== (p.notes ?? null) || set(cur.codes ?? []) !== set(p.codes);
}

/** POST /api/geo-lists { name, kind, codes, family, device_ids, notes? } — make a list and write it to its routers. */
router.post('/', requireWrite, async (req, res) => {
  const p = parseBody(req.body ?? {});
  if (typeof p === 'string') return res.status(400).json({ error: p });
  if (req.user?.siteRoles && !p.deviceIds.length) return res.status(400).json({ error: 'Choose at least one router.' });
  const devs = await writableDevices(req, p.deviceIds);
  if (typeof devs === 'string') return res.status(403).json({ error: devs });
  let row: { id: number } | null;
  try {
    row = await queryOne<{ id: number }>(
      `INSERT INTO geo_address_lists (name, kind, codes, family, notes) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [p.name, p.kind, p.codes, p.family, p.notes]);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: `There's already a list called ${p.name}.` });
    throw err;
  }
  for (const id of devs) await query(`INSERT INTO geo_address_list_devices (list_id, device_id) VALUES ($1, $2)`, [row!.id, id]);
  startListSync(row!.id);
  res.status(201).json(row);
});

/** PUT /api/geo-lists/:id — change it; routers taken off have its entries removed, the rest are synced again. */
router.put('/:id', requireWrite, async (req, res) => {
  const id = Number(req.params.id);
  const cur = await queryOne<{ id: number; name: string; deleting: boolean; kind: string; codes: string[]; family: string; notes: string | null }>(
    `SELECT id, name, deleting, kind, codes, family, notes FROM geo_address_lists WHERE id = $1`, [id]);
  if (!cur || cur.deleting) return res.status(404).json({ error: 'List not found' });
  const p = parseBody(req.body ?? {});
  if (typeof p === 'string') return res.status(400).json({ error: p });
  // Renaming would leave the old list's entries behind on every router.
  if (p.name !== cur.name) return res.status(400).json({ error: 'A list can\'t be renamed: delete it and make a new one.' });
  // The dialog only knows the routers in the caller's view (one site picked at
  // the top, or a site-scoped account): the list's routers outside it stay as
  // they are, rather than being taken off because they weren't sent.
  const sites = siteList(activeSite(req));
  const current = await query<{ device_id: number; site_id: number | null; state: string }>(
    `SELECT g.device_id, g.state, d.site_id FROM geo_address_list_devices g JOIN devices d ON d.id = g.device_id WHERE g.list_id = $1`, [id]);
  const inView = (r: { site_id: number | null }) => !sites || (r.site_id != null && sites.includes(r.site_id));
  // One waiting to be taken off (it was offline) isn't on the list any more: ticking it puts it back.
  const before = current.filter((r) => inView(r) && r.state !== 'removing').map((r) => r.device_id);
  const kept = current.filter((r) => !inView(r)).map((r) => r.device_id);
  const changed = [...p.deviceIds.filter((x) => !before.includes(x) && !kept.includes(x)), ...before.filter((x) => !p.deviceIds.includes(x))];
  // What's in the list goes to every router it's on, so changing it needs
  // write access to all of them, not just to the routers added or taken off.
  const defChanged = definitionChanged(cur, p);
  const affected = defChanged ? [...new Set([...current.map((r) => r.device_id), ...changed])] : changed;
  const devs = await writableDevices(req, changed);
  if (typeof devs === 'string') return res.status(403).json({ error: devs });
  if (defChanged && !(await writesEverywhere(req, current.length ? affected : []))) {
    return res.status(403).json({
      error: 'This list is also on routers you can\'t change, so what\'s in it can only be changed by someone who manages all of them. You can still add your routers to it or take them off.',
    });
  }
  await query(`UPDATE geo_address_lists SET kind = $2, codes = $3, family = $4, notes = $5, updated_at = NOW() WHERE id = $1`,
    [id, p.kind, p.codes, p.family, p.notes]);
  // Only the routers in view: one outside it that is waiting to be taken off isn't put back.
  for (const d of p.deviceIds.filter((x) => !kept.includes(x))) {
    await query(`INSERT INTO geo_address_list_devices (list_id, device_id) VALUES ($1, $2)
                 ON CONFLICT (list_id, device_id) DO UPDATE SET state = CASE WHEN geo_address_list_devices.state = 'removing' THEN 'pending' ELSE geo_address_list_devices.state END`, [id, d]);
  }
  // Pending even where a write is under way with the old contents: it's written again after.
  if (defChanged) await query(`UPDATE geo_address_list_devices SET state = 'pending' WHERE list_id = $1 AND state <> 'removing'`, [id]);
  await query(`UPDATE geo_address_list_devices SET state = 'removing', error = NULL WHERE list_id = $1 AND NOT (device_id = ANY($2::int[])) AND state <> 'removing'`, [id, [...p.deviceIds, ...kept]]);
  // Only the routers this edit touched: with the list as it was, the others have nothing new.
  if (defChanged) startListSync(id);
  else if (changed.length) startListSync(id, changed);
  res.json({ id });
});

/** POST /api/geo-lists/:id/sync { device_id? } — write it now. */
router.post('/:id/sync', requireWrite, async (req, res) => {
  const id = Number(req.params.id);
  // The routers in view: Sync Now with one site picked syncs that site's (#639).
  const { inView } = await routersInView(req, id);
  if (!inView.length) return res.status(404).json({ error: 'List not found, or it has no routers here' });
  const one = req.body?.device_id != null ? Number(req.body.device_id) : null;
  const ids = one != null ? inView.filter((d) => d === one) : inView;
  const devs = await writableDevices(req, ids);
  if (typeof devs === 'string') return res.status(403).json({ error: devs });
  startListSync(id, devs);
  res.status(202).json({ message: 'Syncing' });
});

/** DELETE /api/geo-lists/:id — take its entries off every router, then forget it. */
router.delete('/:id', requireWrite, async (req, res) => {
  const id = Number(req.params.id);
  const cur = await queryOne<{ id: number; name: string }>(`SELECT id, name FROM geo_address_lists WHERE id = $1 AND NOT deleting`, [id]);
  if (!cur) return res.status(404).json({ error: 'List not found' });
  // With one site in view, the list comes off that site's routers and stays on
  // the others' (#639): deleting it everywhere is for a view of all of them.
  const { inView, outside } = await routersInView(req, id);
  if (outside) {
    const devsHere = await writableDevices(req, inView);
    if (typeof devsHere === 'string') return res.status(403).json({ error: devsHere });
    if (!inView.length) {
      return res.status(409).json({ error: `${cur.name} has no routers in this site. Pick All sites at the top to delete it.` });
    }
    await query(`UPDATE geo_address_list_devices SET state = 'removing', error = NULL WHERE list_id = $1 AND device_id = ANY($2::int[])`, [id, inView]);
    startListSync(id, inView);
    return res.status(202).json({
      message: `Taking ${cur.name} off this site's routers. It stays on ${outside} router${outside === 1 ? '' : 's'} in other sites: pick All sites at the top to delete it everywhere.`,
      partial: true,
    });
  }
  const ids = inView;
  if (!ids.length && !(await writesEverywhere(req, ids))) return res.status(403).json({ error: 'This list isn\'t on any of your routers, so it can only be deleted by someone who manages the whole fleet.' });
  const devs = await writableDevices(req, ids);
  if (typeof devs === 'string') return res.status(403).json({ error: devs });
  const row = await queryOne(`UPDATE geo_address_lists SET deleting = TRUE WHERE id = $1 RETURNING id`, [id]);
  if (!row) return res.status(404).json({ error: 'List not found' });
  if (!ids.length) { await query(`DELETE FROM geo_address_lists WHERE id = $1`, [id]); return res.status(204).end(); }
  await query(`UPDATE geo_address_list_devices SET state = 'removing', error = NULL WHERE list_id = $1`, [id]);
  startListSync(id);
  res.status(202).json({ message: 'Removing its entries from its routers' });
});

export default router;
