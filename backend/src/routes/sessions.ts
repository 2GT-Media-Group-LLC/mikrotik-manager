import { decodedPath } from '../utils/requestPath';
// Session log (#415 step 2): connections from NetFlow, one row each, client
// to server, both directions paired. Written by the NetFlow collector; see
// services/netflow/sessions.ts.

import { isIP } from 'net';
import { Router, type Request } from 'express';
import { query, queryOne, queryWithTimeout, isQueryTimeout } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { deviceSiteAccess } from '../utils/siteAccess';
import { siteScopeByNullableDevice } from '../utils/siteScope';
import { namesForAddresses } from '../utils/addressNames';
import { END_REASONS } from '../services/netflow/sessions';
import { SESSION_SEARCH_LIMIT_KEY, sessionSearchLimit } from '../utils/sessionSearchLimit';
import { recordingPaused } from '../services/diskSpace';
import { netflowCollector } from '../services/netflow/NetflowCollector';

const router = Router();
router.use(requireAuth);

export const SESSIONS_MAX_LIMIT = 500;
/** Counting stops here; past it the page says "more than". */
export const SESSIONS_COUNT_CAP = 10_000;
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

/** Filters from the query string, as SQL over `s` (netflow_sessions) and `d` (devices). */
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

type SessionRow = Record<string, unknown> & { total_count?: never; device_id: number | null; server_addr: string };

/** Searches running now, by account. */
const searching = new Map<number, number>();
const SEARCHES_PER_USER = 3;
const SEARCHES_AT_ONCE = 6;

// GET /api/sessions — newest first
router.get('/', async (req, res) => {
  const f = sessionFilters(req);
  if ('error' in f) return res.status(400).json({ error: f.error });
  const limitRaw = one(req.query.limit);
  const offsetRaw = one(req.query.offset);
  const limit = limitRaw === undefined ? 100 : limitRaw === null ? null : int(limitRaw, 1, SESSIONS_MAX_LIMIT);
  const offset = offsetRaw === undefined ? 0 : offsetRaw === null ? null : int(offsetRaw, 0, 1_000_000);
  if (limit === null) return res.status(400).json({ error: `Invalid limit; expected 1 to ${SESSIONS_MAX_LIMIT}` });
  if (offset === null) return res.status(400).json({ error: 'Invalid offset' });

  const where = f.where.length ? `WHERE ${f.where.join(' AND ')}` : '';
  const n = f.params.length;
  // Stopped by Postgres after the time set in Settings, so a long search over
  // a wide range can't run on, and the page can say why instead of showing
  // nothing (#684). Stopped too when the browser goes away: a page left, or
  // a search changed, while this one was running.
  const limitSec = sessionSearchLimit(
    (await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [SESSION_SEARCH_LIMIT_KEY]))?.value);
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableEnded) gone.abort(); });
  // Each search holds two of the pool's connections for as long as it runs, so
  // a handful at once left none for signing in and polling.
  const who = req.user!.userId;
  const mine = searching.get(who) ?? 0;
  if (mine >= SEARCHES_PER_USER || [...searching.values()].reduce((a, b) => a + b, 0) >= SEARCHES_AT_ONCE) {
    return res.status(429).json({
      error: mine >= SEARCHES_PER_USER ? 'Your earlier searches are still running. Wait for one to finish, then try again.'
        : 'Several searches are running already. Try again in a moment.',
      code: 'too_many_searches',
    });
  }
  searching.set(who, mine + 1);
  let rows: SessionRow[];
  let count: { n: number } | null;
  try {
    [rows, count] = await Promise.all([
      queryWithTimeout<SessionRow>(
        `SELECT s.id, s.device_id, d.name AS device_name, s.exporter, s.protocol,
                s.client_addr, s.client_port, s.server_addr, s.server_port,
                s.client_nat_addr, s.client_nat_port, s.server_nat_addr, s.server_nat_port,
                s.client_mac, c.hostname AS client_name, s.app,
                s.started_at, s.ended_at, s.bytes_out, s.bytes_in, s.packets_out, s.packets_in,
                s.flags_out, s.flags_in, s.end_reason
           FROM netflow_sessions s
           LEFT JOIN devices d ON d.id = s.device_id
           LEFT JOIN LATERAL (
             SELECT hostname FROM clients c
               -- As it is known in this session's own site: a laptop that is in two has a name in each.
               JOIN devices cd ON cd.id = c.device_id AND cd.site_id IS NOT DISTINCT FROM d.site_id
              WHERE s.client_mac IS NOT NULL AND c.mac_address = s.client_mac AND c.hostname IS NOT NULL AND c.hostname <> ''
              ORDER BY c.last_seen DESC NULLS LAST LIMIT 1
           ) c ON TRUE
           ${where}
          ORDER BY s.ended_at DESC, s.id DESC
          LIMIT $${n + 1} OFFSET $${n + 2}`,
        [...f.params, limit, offset], limitSec * 1000, gone.signal,
      ),
      queryWithTimeout<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM netflow_sessions s ${where} LIMIT ${SESSIONS_COUNT_CAP + 1}) x`,
        f.params, limitSec * 1000, gone.signal,
      ).then((r) => r[0] ?? null),
    ]);
  } catch (err) {
    if (gone.signal.aborted) return;
    if (!isQueryTimeout(err)) throw err;
    return res.status(503).json({
      error: `The search took longer than ${limitSec} seconds and was stopped. Try a shorter time range, or add an address, port or device. An admin can allow more time under Settings → General.`,
      code: 'query_timeout',
    });
  } finally {
    const left = (searching.get(who) ?? 1) - 1;
    if (left > 0) searching.set(who, left); else searching.delete(who);
  }
  const total = count?.n ?? 0;
  // The server's name, from what a lookup in the device's site answered with
  // (AdGuard Home, or a resolving router's DNS cache, #366). No reverse DNS
  // here: it would hold the list up.
  const serverNames = new Map<string, string>();
  const serverClients = new Map<string, { name: string; mac: string }>();
  const siteOf = new Map<number, number>();
  if (rows.length) {
    const ids = [...new Set(rows.map((r) => r.device_id).filter((d): d is number => d != null))];
    if (ids.length) {
      for (const d of await query<{ id: number; site_id: number | null }>(`SELECT id, site_id FROM devices WHERE id = ANY($1::int[])`, [ids])) {
        siteOf.set(d.id, d.site_id ?? 0);
      }
    }
    const bySite = new Map<number, string[]>();
    for (const r of rows) {
      const site = r.device_id != null ? siteOf.get(r.device_id) ?? 0 : 0;
      bySite.set(site, [...(bySite.get(site) ?? []), r.server_addr]);
    }
    const since = new Date(Date.now() - 7 * 86_400_000);
    for (const [site, ips] of bySite) {
      const names = await namesForAddresses(ips, { sites: [site], since, perAddress: 1 });
      for (const [ip, list] of names) if (list[0]) serverNames.set(`${site}|${ip}`, list[0]);
    }
    // A server on the LAN (a NAS, a printer) is a client MikroTik knows by
    // name, as the Client column shows it, but only DNS answers were looked at
    // here, so it showed as a bare address. Same site only: another site can
    // use the same private range.
    const found = await query<{ site_id: number; ip_address: string; hostname: string; mac_address: string }>(
      `SELECT DISTINCT ON (COALESCE(d.site_id, 0), c.ip_address) COALESCE(d.site_id, 0) AS site_id,
              c.ip_address, c.hostname, c.mac_address
         FROM clients c JOIN devices d ON d.id = c.device_id
        WHERE c.ip_address = ANY($1::text[]) AND COALESCE(c.hostname, '') <> ''
          AND COALESCE(d.site_id, 0) = ANY($2::int[])
        ORDER BY COALESCE(d.site_id, 0), c.ip_address, c.last_seen DESC NULLS LAST`,
      [[...new Set(rows.map((r) => r.server_addr))], [...bySite.keys()]]);
    for (const f of found) serverClients.set(`${f.site_id}|${f.ip_address}`, { name: f.hostname, mac: f.mac_address });
  }
  const serverKey = (r: SessionRow) => `${r.device_id != null ? siteOf.get(r.device_id) ?? 0 : 0}|${r.server_addr}`;
  res.json({
    sessions: rows.map((r) => ({
      ...r,
      server_name: serverNames.get(serverKey(r)) ?? null,
      server_client_name: serverClients.get(serverKey(r))?.name ?? null,
      server_client_mac: serverClients.get(serverKey(r))?.mac ?? null,
      // bigint columns come back as strings
      id: Number(r.id),
      bytes_out: Number(r.bytes_out), bytes_in: Number(r.bytes_in),
      packets_out: Number(r.packets_out), packets_in: Number(r.packets_in),
    })),
    total: Math.min(total, SESSIONS_COUNT_CAP),
    totalCapped: total > SESSIONS_COUNT_CAP,
    // Nothing new is recorded while the disk is nearly full (#771).
    paused: await recordingPaused(),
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
