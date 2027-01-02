// Searching Firewall Logs by the names the page shows (Discussion #85,
// Stanley). The router logs addresses, ports and interfaces; the names are
// added for display, so a search for one is turned into what it stands for.
import { query } from '../config/database';
import { firewallEndpointSql } from '../utils/firewallEventSql';
import { siteList, siteScopeDevices, type SiteScope } from '../utils/siteScope';
import { DNS_NAME_WINDOW_MS, dnsNamesBySite, zoneFilterSql, zoneNames } from './firewallLogEnrich';

/** Most addresses a name search matches, most recently seen first. */
const ADDRESSES_MAX = 5000;
/** namesForAddresses reads this many at a time. */
const DNS_MAX = 2000;

const SRC = firewallEndpointSql('src');
const DST = firewallEndpointSql('dst');
const PROTO = `lower(substring(e.message from 'proto ([A-Za-z0-9-]+)'))`;

/**
 * The addresses whose name contains `term`, as "site|address": the name shown,
 * so an address that had it before, or has it at another site, isn't matched.
 * A client's hostname, else the name a lookup at the site answered with, as
 * withNames() picks them. Names from reverse DNS aren't here: only what was on
 * a page in the last hour is known, so the same search would find different
 * lines from one time to the next.
 */
export async function addressesNamed(term: string, scope: SiteScope): Promise<string[]> {
  const needle = term.toLowerCase();
  const inScope = siteScopeDevices(scope, 'd');
  const clients = await query<{ key: string }>(
    `SELECT x.site_id || '|' || x.ip_address AS key FROM (
       SELECT DISTINCT ON (COALESCE(d.site_id, 0), c.ip_address) COALESCE(d.site_id, 0) AS site_id, c.ip_address, c.hostname, c.last_seen
         FROM clients c JOIN devices d ON d.id = c.device_id
        WHERE COALESCE(c.hostname, '') <> ''${inScope ? ` AND ${inScope}` : ''}
          AND c.ip_address IN (SELECT ip_address FROM clients WHERE position($1 in lower(hostname)) > 0)
        ORDER BY COALESCE(d.site_id, 0), c.ip_address, c.last_seen DESC NULLS LAST
     ) x WHERE position($1 in lower(x.hostname)) > 0
     ORDER BY x.last_seen DESC NULLS LAST LIMIT ${ADDRESSES_MAX}`, [needle]);
  const keys = new Set(clients.map((r) => r.key));

  const sites = siteList(scope);
  const since = new Date(Date.now() - DNS_NAME_WINDOW_MS);
  const where = `last_seen >= $2 AND position($1 in lower(name)) > 0 AND ($3::int[] IS NULL OR site_id = ANY($3::int[]))`;
  const asked = await query<{ site_id: number; ip: string }>(
    `SELECT site_id, ip FROM (
       SELECT site_id, ip, last_seen FROM dns_answers WHERE ${where}
       UNION ALL SELECT site_id, ip, last_seen FROM dns_cache_names WHERE ${where}
     ) n GROUP BY site_id, ip ORDER BY MAX(last_seen) DESC LIMIT ${DNS_MAX}`, [needle, since, sites]);
  if (asked.length) {
    const bySite = new Map<number, string[]>();
    for (const a of asked) bySite.set(a.site_id, [...(bySite.get(a.site_id) ?? []), a.ip]);
    const shown = await dnsNamesBySite(bySite);
    const clientNamed = new Set((await query<{ key: string }>(
      `SELECT DISTINCT COALESCE(d.site_id, 0) || '|' || c.ip_address AS key FROM clients c JOIN devices d ON d.id = c.device_id
        WHERE c.ip_address = ANY($1::text[]) AND COALESCE(c.hostname, '') <> ''`, [asked.map((a) => a.ip)])).map((r) => r.key));
    for (const [key, name] of shown) if (name.toLowerCase().includes(needle) && !clientNamed.has(key)) keys.add(key);
  }
  return [...keys];
}

/**
 * SQL for the lines of `e` (events, joined with their devices `d`) that show
 * `term` in a name: each part is one way to match, to be joined with OR. Empty
 * when it's in no name.
 */
export async function nameSearchSql(term: string, o: {
  scope: SiteScope;
  /** Resolve names is on, so the page shows names for addresses. */
  names: boolean;
  /** The grouped view names an application by the destination port alone. */
  grouped: boolean;
  services: Map<string, string>;
  zones: Map<number, Record<string, string>>;
  p: (v: unknown) => string;
}): Promise<string[]> {
  const needle = term.toLowerCase();
  const parts: string[] = [];

  const services = [...o.services].filter(([, name]) => name.toLowerCase().includes(needle)).map(([key]) => key);
  if (services.length) {
    // The port first: it costs less to read than the protocol, and rules most lines out.
    const serviceIn = (port: string, keys: string[]) => {
      const ports = o.p([...new Set(keys.map((k) => k.slice(k.indexOf('/') + 1)))]);
      return `(${port} = ANY(${ports}::text[]) AND (${PROTO} || '/' || ${port}) = ANY(${o.p(keys)}::text[]))`;
    };
    parts.push(serviceIn(DST.port, services));
    // A reply goes by its source port, unless its destination port has a name.
    if (!o.grouped) parts.push(`(${serviceIn(SRC.port, services)} AND NOT COALESCE(${serviceIn(DST.port, [...o.services.keys()])}, FALSE))`);
  }

  const zones = zoneNames(o.zones).filter((z) => z.toLowerCase().includes(needle));
  if (zones.length) parts.push(zoneFilterSql('from', zones, o.zones, o.p), zoneFilterSql('to', zones, o.zones, o.p));

  if (o.names) {
    const keys = await addressesNamed(term, o.scope);
    if (keys.length) {
      // IPv4 and IPv6 apart: reading just an IPv4 address costs a third as much.
      const v6 = keys.filter((k) => k.includes(':'));
      const v4 = keys.filter((k) => !k.includes(':'));
      for (const [list, ends] of [[v4, [SRC.v4, DST.v4]], [v6, [SRC.address, DST.address]]] as const) {
        if (!list.length) continue;
        const pairs = o.p(list);
        for (const end of ends) parts.push(`(COALESCE(d.site_id, 0) || '|' || ${end}) = ANY(${pairs}::text[])`);
      }
    }
  }
  return parts;
}

