// Searches of the session log (#751). A search runs once and its matches' ids
// are kept in Redis for a while, in order, so a page is a lookup of a hundred
// rows by id rather than the whole search and its count again: the table can
// hold hundreds of millions of rows. The CSV export reads the same ids.

import { createHash, randomBytes } from 'crypto';
import { query, queryWithTimeout } from '../config/database';
import { limiterRedis } from '../config/redis';
import { namesForAddresses } from '../utils/addressNames';
import type { SiteScope } from '../utils/siteScope';

/** Most matches a search keeps, counts and exports; past it the page says "10,000+". */
export const SESSIONS_KEPT = 10_000;
/** How long a search's matches are kept after it was last used. */
const KEEP_SEC = 15 * 60;
/** Searches kept for one account, so a script can't fill Redis; the oldest goes first. */
const SEARCHES_KEPT = 10;
const REDIS_TIMEOUT_MS = 1_500;

export interface Matches { ids: number[]; capped: boolean }

const searchKey = (userId: number, id: string) => `mtm:sessions:search:${userId}:${id}`;
const listKey = (userId: number) => `mtm:sessions:searches:${userId}`;

export const isSearchId = (v: string): boolean => /^[0-9a-f]{32}$/.test(v);
export const newSearchId = (): string => randomBytes(16).toString('hex');

/**
 * What a kept search answers: these filters, in this site scope. A page that
 * asks with anything else gets a search of its own. The account is in the key.
 */
export function searchSignature(filters: Record<string, string | undefined>, site: SiteScope): string {
  const asked = Object.keys(filters).sort().map((k) => [k, filters[k]?.trim() ?? '']);
  return createHash('sha256').update(JSON.stringify([asked, Array.isArray(site) ? [...site].sort((a, b) => a - b) : site])).digest('hex');
}

/** The connection that fails at once while Redis is down, with a limit for one that hangs. */
function inTime<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error('redis timeout')), REDIS_TIMEOUT_MS); })])
    .finally(() => clearTimeout(timer));
}

/** A kept search, or null: expired, other filters or another site, or Redis is down. */
export async function keptMatches(userId: number, id: string, signature: string): Promise<Matches | null> {
  try {
    const r = limiterRedis();
    const raw = await inTime(r.get(searchKey(userId, id)));
    if (!raw) return null;
    const [sig, capped, ids] = raw.split('|');
    if (sig !== signature) return null;
    await inTime(Promise.all([r.expire(searchKey(userId, id), KEEP_SEC), r.expire(listKey(userId), KEEP_SEC)]));
    return { ids: ids ? ids.split(',').map(Number) : [], capped: capped === '1' };
  } catch { return null; }
}

/** Keep a search's matches under `id`, replacing what was there. False when Redis couldn't. */
export async function keepMatches(userId: number, id: string, signature: string, m: Matches): Promise<boolean> {
  try {
    const r = limiterRedis();
    const list = listKey(userId);
    await inTime(r.set(searchKey(userId, id), `${signature}|${m.capped ? 1 : 0}|${m.ids.join(',')}`, 'EX', KEEP_SEC));
    await inTime((async () => {
      await r.lrem(list, 0, id);
      await r.lpush(list, id);
      const old = await r.lrange(list, SEARCHES_KEPT, -1);
      if (old?.length) await r.del(...old.map((o) => searchKey(userId, o)));
      await r.ltrim(list, 0, SEARCHES_KEPT - 1);
      await r.expire(list, KEEP_SEC);
    })());
    return true;
  } catch { return false; }
}

/** The matching ids, newest first. `where` is over `s` (netflow_sessions). */
export async function findSessions(where: string, params: unknown[], ms: number, signal: AbortSignal): Promise<Matches> {
  const rows = await queryWithTimeout<{ id: string }>(
    `SELECT s.id FROM netflow_sessions s ${where} ORDER BY s.ended_at DESC, s.id DESC LIMIT ${SESSIONS_KEPT + 1}`, params, ms, signal);
  return { ids: rows.slice(0, SESSIONS_KEPT).map((r) => Number(r.id)), capped: rows.length > SESSIONS_KEPT };
}

/** One page's ids straight from the table, for a page past the ids a search keeps. */
export async function findSessionsPage(where: string, params: unknown[], limit: number, offset: number, ms: number, signal: AbortSignal): Promise<number[]> {
  const n = params.length;
  const rows = await queryWithTimeout<{ id: string }>(
    `SELECT s.id FROM netflow_sessions s ${where} ORDER BY s.ended_at DESC, s.id DESC LIMIT $${n + 1} OFFSET $${n + 2}`,
    [...params, limit, offset], ms, signal);
  return rows.map((r) => Number(r.id));
}

export interface SessionRow {
  id: number;
  device_id: number | null;
  device_name: string | null;
  exporter: string | null;
  protocol: number;
  client_addr: string; client_port: number;
  server_addr: string; server_port: number;
  client_nat_addr: string | null; client_nat_port: number | null;
  server_nat_addr: string | null; server_nat_port: number | null;
  client_mac: string | null; client_name: string | null;
  app: string | null;
  started_at: Date; ended_at: Date;
  bytes_out: number; bytes_in: number; packets_out: number; packets_in: number;
  flags_out: number | null; flags_in: number | null;
  end_reason: string;
  server_name: string | null;
  server_client_name: string | null;
  server_client_mac: string | null;
}

/**
 * The sessions with these ids, in their order, with their names. `site` (a
 * predicate on `s.device_id`) is applied again: a device can have moved to
 * another site since the search. Ones deleted since are left out.
 */
export async function loadSessions(ids: number[], site: string | null, ms: number, signal: AbortSignal): Promise<SessionRow[]> {
  if (!ids.length) return [];
  const found = await queryWithTimeout<SessionRow>(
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
      WHERE s.id = ANY($1::bigint[])${site ? ` AND ${site}` : ''}`,
    [ids], ms, signal);
  // bigint columns come back as strings
  const byId = new Map(found.map((r) => [Number(r.id), r]));
  return withServerNames(ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [{
      ...r, id,
      bytes_out: Number(r.bytes_out), bytes_in: Number(r.bytes_in),
      packets_out: Number(r.packets_out), packets_in: Number(r.packets_in),
    }] : [];
  }));
}

async function withServerNames(rows: SessionRow[]): Promise<SessionRow[]> {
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
    const bySite = new Map<number, Set<string>>();
    for (const r of rows) {
      const site = r.device_id != null ? siteOf.get(r.device_id) ?? 0 : 0;
      const ips = bySite.get(site) ?? new Set<string>();
      bySite.set(site, ips.add(r.server_addr));
    }
    const since = new Date(Date.now() - 7 * 86_400_000);
    for (const [site, ips] of bySite) {
      const names = await namesForAddresses([...ips], { sites: [site], since, perAddress: 1 });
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
  return rows.map((r) => ({
    ...r,
    server_name: serverNames.get(serverKey(r)) ?? null,
    server_client_name: serverClients.get(serverKey(r))?.name ?? null,
    server_client_mac: serverClients.get(serverKey(r))?.mac ?? null,
  }));
}
