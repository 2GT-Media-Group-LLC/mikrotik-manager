// Reads a NextDNS profile's query log (#710) through its API
// (https://docs.nextdns.io/api-reference). The API key goes in a header, to
// NextDNS's own host only, whose certificate is always checked; redirects
// aren't followed.
//
// NextDNS allows 300 reads a minute per profile, shared by everything that
// uses it, and answers 429 beyond that or an account's own limit. A source it
// turned away waits longer after each refusal.

import { query } from '../../config/database';
import { unseal } from '../../utils/sealed';
import { isLocalAddress } from '../netflow/attribution';
import { siteGateways } from '../topology/siteGateway';
import { network6 } from '../../utils/ipam6';
import { requestJson } from './DnsLogService';
import { fromNextdns, matchNote, type NextdnsEntry, type SiteAddresses } from './nextdnsLog';
import type { QueryLogItem } from './adguardLog';

export const NEXTDNS_URL = 'https://api.nextdns.io';
const PAGE = 1000;
const MAX_PAGES = 20;
/** The newest entries are left for the next read, so ones still arriving aren't passed over. */
const SETTLE_MS = 30_000;
/** After a long outage, go back this far at most. */
const MAX_BACK_MS = 24 * 3_600_000;
const BACKOFF_MIN_MS = 2 * 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;

export interface NextdnsLogin {
  id?: number;
  site_id?: number;
  /** The profile's ID. */
  username: string;
  /** The API key, sealed. */
  password: string;
  public_addresses?: string;
}

interface ApiError { code?: string; detail?: string }
class NextdnsError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs: number | null = null) { super(message); }
}

const waiting = new Map<number, { until: number; delay: number }>();

/** Until when a source NextDNS turned away is left alone, or null. */
export function nextdnsWaitsUntil(id: number, now = Date.now()): number | null {
  const w = waiting.get(id);
  return w && w.until > now ? w.until : null;
}

/** Forget a wait: the source was changed or removed. */
export function clearNextdnsWait(id: number): void { waiting.delete(id); }

function backOff(id: number | undefined, retryAfterMs: number | null): void {
  if (id === undefined) return;
  const delay = Math.min(BACKOFF_MAX_MS, Math.max((waiting.get(id)?.delay ?? BACKOFF_MIN_MS / 2) * 2, retryAfterMs ?? 0));
  waiting.set(id, { until: Date.now() + delay, delay });
}

async function get(src: NextdnsLogin, path: string): Promise<Record<string, unknown>> {
  const key = src.password ? unseal(src.password) : '';
  if (!key) throw new NextdnsError('Enter the API key from your NextDNS account page.', 0);
  let r: Awaited<ReturnType<typeof requestJson>>;
  try {
    r = await requestJson(`${NEXTDNS_URL}${path}`, { headers: { 'X-Api-Key': key }, tlsVerify: true, product: 'NextDNS' });
  } catch (e) {
    throw new NextdnsError(`NextDNS couldn’t be read: ${(e as Error).message}`, 0);
  }
  const body = (r.body && typeof r.body === 'object' ? r.body : {}) as Record<string, unknown>;
  const err = Array.isArray(body.errors) ? (body.errors as ApiError[])[0] : undefined;
  if (r.status === 200 && !err) return body;
  if (r.status === 429) {
    const secs = Number(r.retryAfter);
    throw new NextdnsError('NextDNS is limiting requests, so its log is read less often for a while.', 429, Number.isFinite(secs) && secs > 0 ? secs * 1000 : null);
  }
  if (err?.code === 'insufficientRole') throw new NextdnsError('This API key’s account may not read that profile’s logs.', r.status);
  if (r.status === 401 || r.status === 403) throw new NextdnsError('NextDNS refused the API key', r.status);
  if (r.status === 404) throw new NextdnsError('NextDNS has no such profile for this API key', 404);
  const what = err?.detail || err?.code;
  throw new NextdnsError(what ? `NextDNS: ${String(what).slice(0, 200)}` : `NextDNS answered HTTP ${r.status}`, r.status);
}

const profilePath = (src: NextdnsLogin) => `/profiles/${encodeURIComponent(src.username)}`;

/** Oldest first, so when there's more than one read may take, the next one goes on from there. */
async function readEntries(src: NextdnsLogin, since: number, limit: number, maxPages: number): Promise<NextdnsEntry[]> {
  const now = Date.now();
  const to = now - SETTLE_MS;
  // `from` is inclusive, and the entry at `since` has been counted.
  const from = Math.max(since + 1, now - MAX_BACK_MS);
  if (from >= to) return [];
  const out: NextdnsEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    // raw: every lookup, as the other DNS servers log them. The default view leaves out repeats.
    const q = new URLSearchParams({ raw: '1', sort: 'asc', from: new Date(from).toISOString(), to: new Date(to).toISOString(), limit: String(limit) });
    if (cursor) q.set('cursor', cursor);
    let body: Record<string, unknown>;
    try { body = await get(src, `${profilePath(src)}/logs?${q}`); } catch (e) {
      if (e instanceof NextdnsError && e.status === 429) {
        backOff(src.id, e.retryAfterMs);
        if (out.length) return out;   // what was read counts; the next read goes on from it
      }
      throw e;
    }
    if (!Array.isArray(body.data)) throw new NextdnsError('NextDNS answered without a query log', 200);
    out.push(...body.data as NextdnsEntry[]);
    const next = (body.meta as { pagination?: { cursor?: unknown } } | undefined)?.pagination?.cursor;
    if (typeof next !== 'string' || !next || next === cursor || !body.data.length) break;
    cursor = next;
  }
  if (src.id !== undefined) waiting.delete(src.id);
  return out;
}

/** The addresses in a source's Public Addresses field. */
export const publicAddressList = (v: string | undefined) => (v ?? '').split(/[\s,]+/).filter(Boolean);

/**
 * The site's addresses on the internet: those its routers and its SNMP gateway
 * hold, and the ones an admin entered (a router behind the ISP's own box, or
 * CGNAT, holds none).
 */
export async function siteAddresses(siteId: number, entered: string | undefined): Promise<SiteAddresses> {
  const rows = await query<{ v4: { address?: string }[] | null; v6: { address?: string }[] | null }>(
    `SELECT ip_addresses_jsonb AS v4, ipv6_addresses_jsonb AS v6 FROM devices WHERE site_id = $1`, [siteId]);
  const found = new Set(publicAddressList(entered));
  const routers6: string[] = [];
  const addresses = (v: unknown) => (Array.isArray(v) ? v as { address?: string }[] : []).map((a) => a?.address ?? '');
  for (const r of rows) {
    for (const a of addresses(r.v4)) {
      const ip = a.split('/')[0];
      if (ip && !isLocalAddress(ip)) found.add(ip);
    }
    for (const a of addresses(r.v6)) {
      const ip = a.split('/')[0];
      if (!ip || isLocalAddress(ip)) continue;
      routers6.push(ip);
      found.add(network6(a)?.cidr ?? ip);
    }
  }
  for (const g of await siteGateways([siteId])) for (const w of g.wan) found.add(w.address);
  return { public: [...found], routers6 };
}

/** New entries since `since`, tied to the site's clients where that's certain. */
export async function readNextdns(src: NextdnsLogin, since: number): Promise<{ items: QueryLogItem[]; note: string | null }> {
  const until = src.id !== undefined ? nextdnsWaitsUntil(src.id) : null;
  if (until) {
    const min = Math.ceil((until - Date.now()) / 60_000);
    throw new NextdnsError(`NextDNS is limiting requests. Its log is read again in ${min} minute${min === 1 ? '' : 's'}.`, 429);
  }
  const entries = await readEntries(src, since, PAGE, MAX_PAGES);
  const site = await siteAddresses(src.site_id ?? 0, src.public_addresses);
  return { items: fromNextdns(entries, site), note: matchNote(entries, site) };
}

/** Check a key and profile: how many recent entries, and what the profile's log settings leave out. */
export async function testNextdns(src: NextdnsLogin): Promise<{ entries: number; notes: string[] }> {
  const login = { ...src, id: undefined };
  let settings: { enabled?: boolean; drop?: { ip?: boolean; domain?: boolean } } | undefined;
  try {
    settings = (await get(login, `${profilePath(login)}/settings/logs`)).data as typeof settings;
  } catch (e) {
    if (!(e instanceof NextdnsError) || e.status !== 404) throw e;
    // The key works, or this fails the same way: say which profiles it has.
    const list = (await get(login, '/profiles')).data;
    const names = (Array.isArray(list) ? list as { id?: string; name?: string | null }[] : []).slice(0, 10)
      .map((p) => (p.name ? `${p.name} (${p.id})` : String(p.id)));
    throw new Error(names.length ? `This API key has no profile ${login.username}. Its profiles: ${names.join(', ')}.` : 'This API key’s account has no profiles.', { cause: e });
  }
  if (settings?.enabled === false) throw new Error('This profile keeps no logs. Turn them on in NextDNS under Settings → Logs.');
  if (settings?.drop?.domain) throw new Error('This profile doesn’t log domain names, so there is nothing to count. Turn them on in NextDNS under Settings → Logs.');
  const entries = await readEntries(login, Date.now() - 3_600_000, 10, 1);
  return {
    entries: entries.length,
    notes: settings?.drop?.ip ? ['It doesn’t log client IPs, so lookups are counted for the site but can’t be tied to clients.'] : [],
  };
}
