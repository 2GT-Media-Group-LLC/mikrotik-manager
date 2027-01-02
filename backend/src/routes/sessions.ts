import { decodedPath } from '../utils/requestPath';
// Session log (#415 step 2): connections from NetFlow, one row each, client
// to server, both directions paired. Written by the NetFlow collector; see
// services/netflow/sessions.ts.

import { once } from 'events';
import { isIP } from 'net';
import { Router, type Request, type Response } from 'express';
import { queryOne, isQueryTimeout } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { deviceSiteAccess } from '../utils/siteAccess';
import { siteScopeByNullableDevice } from '../utils/siteScope';
import { END_REASONS } from '../services/netflow/sessions';
import { SESSION_SEARCH_LIMIT_KEY, sessionSearchLimit } from '../utils/sessionSearchLimit';
import { recordingPaused } from '../services/diskSpace';
import { findSessions, findSessionsPage, isSearchId, keepMatches, keptMatches, loadSessions, newSearchId, searchSignature, type Matches } from '../services/sessionSearch';
import { sessionCsvHeader, sessionCsvRows } from '../utils/sessionCsv';
import { netflowCollector } from '../services/netflow/NetflowCollector';

const router = Router();
router.use(requireAuth);

export const SESSIONS_MAX_LIMIT = 500;
const DEFAULT_WINDOW_MS = 24 * 60 * 60_000;

const PROTOCOLS: Record<string, number> = { tcp: 6, udp: 17, icmp: 1, icmpv6: 58, gre: 47, esp: 50 };

function one(v: unknown): string | undefined | null {
  if (v === undefined) return undefined;
  return typeof v === 'string' ? v : null;
}

function int(v: string, min: number, max?: number): number | null {
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min || (max !== undefined && n > max)) return null;
  return n;
}

type Addr = { value: string; subnet: boolean };

/**
 * An address, or a subnet in CIDR form (#666), as typed in the Sessions
 * search. Null when it is neither. A subnet keeps its host bits; the query
 * takes the network part.
 */
export function parseAddressOrSubnet(v: string): Addr | null {
  const a = v.trim().toLowerCase();
  const slash = a.indexOf('/');
  if (slash < 0) return /^[0-9a-f.:]{2,45}$/.test(a) ? { value: a, subnet: false } : null;
  const ip = a.slice(0, slash), len = a.slice(slash + 1);
  const family = isIP(ip);
  if (!family || !/^\d{1,3}$/.test(len) || Number(len) > (family === 4 ? 32 : 128)) return null;
  return { value: `${ip}/${Number(len)}`, subnet: true };
}

type Parsed = { where: string[]; params: unknown[] } | { error: string };

/** Filters from the query string, as SQL over `s` (netflow_sessions). */
export function sessionFilters(req: Request): Parsed {
  const q = req.query;
  const raw = {
    deviceId: one(q.deviceId), since: one(q.since), until: one(q.until), address: one(q.address),
    peer: one(q.peer), port: one(q.port), protocol: one(q.protocol), reason: one(q.reason), app: one(q.app),
  };
  for (const [k, v] of Object.entries(raw)) if (v === null) return { error: `Invalid ${k}` };

  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };

  const since = raw.since ? new Date(raw.since) : new Date(Date.now() - DEFAULT_WINDOW_MS);
  if (Number.isNaN(since.getTime())) return { error: 'Invalid since; expected a date/time' };
  where.push(`s.ended_at >= ${p(since.toISOString())}`);
  if (raw.until) {
    const until = new Date(raw.until);
    if (Number.isNaN(until.getTime())) return { error: 'Invalid until; expected a date/time' };
    where.push(`s.started_at <= ${p(until.toISOString())}`);
  }
  if (raw.deviceId) {
    const id = int(raw.deviceId, 1);
    if (id === null) return { error: 'Invalid deviceId' };
    where.push(`s.device_id = ${p(id)}`);
  }
  const addr = (v: string | undefined, name: string): Addr | undefined | { error: string } => {
    if (!v?.trim()) return undefined;
    return parseAddressOrSubnet(v) ?? { error: `Invalid ${name}; expected an IPv4 or IPv6 address or subnet` };
  };
  const address = addr(raw.address ?? undefined, 'address');
  const peer = addr(raw.peer ?? undefined, 'peer');
  if (address && 'error' in address) return address;
  if (peer && 'error' in peer) return peer;
  // An end matches by its real address or its translated one, so a public
  // address finds the client behind masquerade, and a port forward's outside
  // address finds the server behind it. A subnet (#666) matches any address
  // inside it; the CASE keeps a stray value that isn't an address from
  // failing the cast.
  const match = (col: string, a: Addr, ph: string) => a.subnet
    ? `(CASE WHEN ${col} ~ '^[0-9a-fA-F.:]{2,45}$' THEN ${col}::inet <<= network(${ph}::inet) ELSE false END)`
    : `${col} = ${ph}`;
  const clientEnd = (a: Addr, ph: string) => `(${match('s.client_addr', a, ph)} OR ${match('s.client_nat_addr', a, ph)})`;
  const serverEnd = (a: Addr, ph: string) => `(${match('s.server_addr', a, ph)} OR ${match('s.server_nat_addr', a, ph)})`;
  if (address && peer) {
    // Sessions between two addresses (#649): one at each end, whichever of
    // them opened the connection.
    const a = p(address.value), b = p(peer.value);
    where.push(`((${clientEnd(address, a)} AND ${serverEnd(peer, b)}) OR (${clientEnd(peer, b)} AND ${serverEnd(address, a)}))`);
  } else if (address || peer) {
    const single = (address || peer) as Addr;
    const ph = p(single.value);
    where.push(`(${clientEnd(single, ph)} OR ${serverEnd(single, ph)})`);
  }
  if (raw.port?.trim()) {
    const port = int(raw.port.trim(), 0, 65535);
    if (port === null) return { error: 'Invalid port' };
    const ph = p(port);
    where.push(`(s.server_port = ${ph} OR s.client_port = ${ph} OR s.server_nat_port = ${ph} OR s.client_nat_port = ${ph})`);
  }
  if (raw.protocol?.trim()) {
    const name = raw.protocol.trim().toLowerCase();
    const num = PROTOCOLS[name] ?? int(name, 0, 255);
    if (num === null || num === undefined) return { error: 'Invalid protocol' };
    where.push(`s.protocol = ${p(num)}`);
  }
  if (raw.reason?.trim()) {
    const r = raw.reason.trim();
    if (!(END_REASONS as readonly string[]).includes(r)) return { error: 'Invalid reason' };
    where.push(`s.end_reason = ${p(r)}`);
  }
  if (raw.app?.trim()) {
    const app = raw.app.trim();
    if (app.length > 32) return { error: 'Invalid app' };
    where.push(`s.app = ${p(app)}`);
  }
  const site = siteScopeByNullableDevice(activeSite(req), 's.device_id');
  if (site) where.push(site);
  return { where, params };
}

/** Searches running now, by account. */
const searching = new Map<number, number>();
const SEARCHES_PER_USER = 3;
const SEARCHES_AT_ONCE = 6;
/** Sessions read at a time for an export. */
const EXPORT_BATCH = 1_000;

/**
 * Run `work` as one of the account's searches: a slot among those allowed at
 * once, the time limit from Settings, and a signal for when the browser has
 * gone. Answers 429 or 503 itself when there's no slot or the time is up.
 * A page of a search already done (`kept`) is quick and takes no slot.
 */
async function asSearch(req: Request, res: Response, kept: boolean, work: (ms: number, signal: AbortSignal) => Promise<void>): Promise<void> {
  // Stopped by Postgres after the time set in Settings, so a long search over
  // a wide range can't run on, and the page can say why instead of showing
  // nothing (#684). Stopped too when the browser goes away: a page left, or
  // a search changed, while this one was running.
  const limitSec = sessionSearchLimit(
    (await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [SESSION_SEARCH_LIMIT_KEY]))?.value);
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableEnded) gone.abort(); });
  // Each search holds one of the pool's connections for as long as it runs, so
  // a handful at once left few for signing in and polling.
  const who = req.user!.userId;
  const mine = searching.get(who) ?? 0;
  if (!kept && (mine >= SEARCHES_PER_USER || [...searching.values()].reduce((a, b) => a + b, 0) >= SEARCHES_AT_ONCE)) {
    res.status(429).json({
      error: mine >= SEARCHES_PER_USER ? 'Your earlier searches are still running. Wait for one to finish, then try again.'
        : 'Several searches are running already. Try again in a moment.',
      code: 'too_many_searches',
    });
    return;
  }
  if (!kept) searching.set(who, mine + 1);
  try {
    await work(limitSec * 1000, gone.signal);
  } catch (err) {
    if (gone.signal.aborted) return;
    // Part of an export has gone out already: break it off, so the browser says it failed.
    if (res.headersSent) { console.error('[Sessions] export failed:', err); res.destroy(); return; }
    if (!isQueryTimeout(err)) throw err;
    res.status(503).json({
      error: `The search took longer than ${limitSec} seconds and was stopped. Try a shorter time range, or add an address, port or device. An admin can allow more time under Settings → General.`,
      code: 'query_timeout',
    });
  } finally {
    if (!kept) {
      const left = (searching.get(who) ?? 1) - 1;
      if (left > 0) searching.set(who, left); else searching.delete(who);
    }
  }
}

/** The search a request names with `?search=`: undefined for none, null when it isn't an id. */
function askedSearch(req: Request): string | undefined | null {
  const id = one(req.query.search);
  return id ? (isSearchId(id) ? id : null) : id === undefined ? undefined : null;
}

const FILTERS = ['deviceId', 'since', 'until', 'address', 'peer', 'port', 'protocol', 'reason', 'app'] as const;
const signatureOf = (req: Request) =>
  searchSignature(Object.fromEntries(FILTERS.map((k) => [k, one(req.query[k]) ?? undefined])), activeSite(req));

// GET /api/sessions — newest first
// The answer's `search` names the search. Sent back with the same filters and
// another offset, it pages through the matches as they were found (#751);
// with `rerun=1` the search runs again in its place.
router.get('/', async (req, res) => {
  const f = sessionFilters(req);
  if ('error' in f) return res.status(400).json({ error: f.error });
  const limitRaw = one(req.query.limit);
  const offsetRaw = one(req.query.offset);
  const limit = limitRaw === undefined ? 100 : limitRaw === null ? null : int(limitRaw, 1, SESSIONS_MAX_LIMIT);
  const offset = offsetRaw === undefined ? 0 : offsetRaw === null ? null : int(offsetRaw, 0, 1_000_000);
  if (limit === null) return res.status(400).json({ error: `Invalid limit; expected 1 to ${SESSIONS_MAX_LIMIT}` });
  if (offset === null) return res.status(400).json({ error: 'Invalid offset' });
  const asked = askedSearch(req);
  if (asked === null) return res.status(400).json({ error: 'Invalid search' });

  const where = `WHERE ${f.where.join(' AND ')}`;
  const site = siteScopeByNullableDevice(activeSite(req), 's.device_id');
  const who = req.user!.userId;
  const signature = signatureOf(req);
  const kept = asked && req.query.rerun !== '1' ? await keptMatches(who, asked, signature) : null;
  // Past the ids kept, a page is read from the table as it is now.
  const past = (m: Matches) => m.capped && offset + limit > m.ids.length;
  await asSearch(req, res, !!kept && !past(kept), async (ms, signal) => {
    let search: string | null = asked ?? newSearchId();
    let found = kept;
    if (!found) {
      found = await findSessions(where, f.params, ms, signal);
      if (!await keepMatches(who, search, signature, found)) search = null;
    }
    const ids = past(found)
      ? await findSessionsPage(where, f.params, limit, offset, ms, signal)
      : found.ids.slice(offset, offset + limit);
    res.json({
      sessions: await loadSessions(ids, site, ms, signal),
      total: found.ids.length,
      totalCapped: found.capped,
      search,
      // Nothing new is recorded while the disk is nearly full (#771).
      paused: await recordingPaused(),
    });
  });
});

// GET /api/sessions/export — every match, up to SESSIONS_KEPT, as CSV (#751)
router.get('/export', async (req, res) => {
  const f = sessionFilters(req);
  if ('error' in f) return res.status(400).json({ error: f.error });
  const asked = askedSearch(req);
  if (asked === null) return res.status(400).json({ error: 'Invalid search' });

  const site = siteScopeByNullableDevice(activeSite(req), 's.device_id');
  await asSearch(req, res, false, async (ms, signal) => {
    const found = (asked ? await keptMatches(req.user!.userId, asked, signatureOf(req)) : null)
      ?? await findSessions(`WHERE ${f.where.join(' AND ')}`, f.params, ms, signal);
    // Read before the headers go out, so a failure can still be answered.
    let rows = await loadSessions(found.ids.slice(0, EXPORT_BATCH), site, ms, signal);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sessions-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv"`);
    res.write(sessionCsvHeader());
    for (let at = EXPORT_BATCH; ; at += EXPORT_BATCH) {
      // A slow browser is waited for, rather than holding every row in memory.
      if (!res.write(sessionCsvRows(rows))) await once(res, 'drain', { signal });
      if (at >= found.ids.length) break;
      rows = await loadSessions(found.ids.slice(at, at + EXPORT_BATCH), site, ms, signal);
    }
    res.end();
  });
});

// PUT /api/sessions/devices/:id — { enabled } turns the session log on or off for a device
const deviceFromPath = (req: Request): number | null => {
  // Decoded and lower-cased like the other site checks, so /DEVICES/5 is checked too (GHSA-4rjj-7mfg-vrpg).
  const path = decodedPath(req);
  if (path === null) return NaN;
  const m = /^\/devices\/(\d+)$/.exec(path);
  return m ? Number(m[1]) : null;
};
router.put('/devices/:id', deviceSiteAccess(deviceFromPath), requireWrite, async (req, res) => {
  const id = int(String(req.params.id), 1);
  if (id === null) return res.status(400).json({ error: 'Invalid device id' });
  const { enabled } = req.body as { enabled?: unknown };
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });
  const row = await queryOne<{ id: number }>(
    `UPDATE devices SET netflow_sessions = $2 WHERE id = $1 RETURNING id`, [id, enabled]);
  if (!row) return res.status(404).json({ error: 'Device not found' });
  netflowCollector.refreshDevices();
  res.json({ id, sessions: enabled });
});

export default router;
