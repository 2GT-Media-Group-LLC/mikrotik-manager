import { Router, type Request } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite, writableScope } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteList, siteScopeDevices } from '../utils/siteScope';
import { routerNetworks, routerNetworks6, snmpNetworks } from '../services/ipam';
import {
  parseCidr6, cidrText6, inSubnet6, nextFree6, unassignedGroups6, parse6, text6, isUla6, compare6,
} from '../utils/ipam6';
import {
  parseRanges, freeSummary, overlaps, inSubnet, unassignedGroups, duplicateAddresses, inRanges, hostBounds, inUseNow,
  type DiscoveredNet,
} from '../utils/ipam';
import { ipToInt, parseCidr, cidrText } from '../utils/ipv4Renumber';
import { MANAGED_MAC, OTHER_GEAR_MAC, currentIpOrder } from '../utils/clientPorts';

/**
 * IPAM (Inventory → IPAM): subnets discovered from managed routers and SNMP
 * gateways or added by hand, the addresses in each, and reservations (MTM's
 * own and copies of routers' static DHCP leases). IPv4, and IPv6 alongside
 * (utils/ipam6.ts): IPv6 subnets list the addresses in use, not free counts.
 */
const router = Router();
router.use(requireAuth);

type Stored = { id: number; site_id: number | null; cidr: string; name: string | null; vlan_id: number | null; gateway: string | null; notes: string | null; manual: boolean; hidden: boolean };
type Reservation = { id: number; site_id: number | null; address: string; mac: string | null; name: string | null; note: string | null; source: 'mtm' | 'dhcp'; device_id: number | null; device_name: string | null; dhcp_server: string | null; on_router: boolean | null; router_mac: string | null; router_name: string | null; seen_at: string | null };
type ClientRow = { site_id: number | null; ip: string; mac: string; hostname: string | null; last_seen: string | null; ip_seen_at: string | null; active: boolean; device_name: string; gear: boolean };
type Pool = { site_id: number | null; device_id: number; device_name: string; name: string; ranges: string; size: number | null; used: number | null };
type Neighbor6 = { site_id: number | null; ip: string; mac: string; hostname: string | null; seen_at: string; via: string | null };
const isV6 = (cidrOrIp: string) => cidrOrIp.includes(':');

const key = (siteId: number | null, cidr: string) => `${siteId ?? 0}|${cidr}`;
const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Everything a subnet view needs, for the sites in `scope`. */
async function load(req: Request) {
  const scope = activeSite(req);
  const sites = siteList(scope);
  const devFilter = siteScopeDevices(scope, 'd');
  const siteCond = (col: string) => (sites ? `${col} = ANY($1::int[])` : 'TRUE');
  const params = sites ? [sites] : [];
  const [routerNets, snmpAll, stored, reservations, clients, devices, pools, siteRows, routerNets6, devices6, neighbors6] = await Promise.all([
    routerNetworks(devFilter),
    snmpNetworks(sites),
    query<Stored>(`SELECT id, site_id, cidr::text AS cidr, name, vlan_id, host(gateway) AS gateway, notes, manual, hidden FROM ipam_subnets WHERE ${sites ? 'site_id = ANY($1::int[])' : 'TRUE'}`, params),
    // A router moved to another site leaves its reservations here, without its name.
    query<Reservation>(
      `SELECT r.id, r.site_id, host(r.address) AS address, r.mac, r.name, r.note, r.source, d.id AS device_id, d.name AS device_name,
              r.dhcp_server, r.on_router, r.router_mac, r.router_name, r.seen_at
         FROM ipam_reservations r LEFT JOIN devices d ON d.id = r.device_id AND ${siteCond('d.site_id')} WHERE ${siteCond('r.site_id')}`, params),
    // One address per client and site, its current one (#628): a switch's row
    // keeps an address the client gave up long ago, and counted as well, it
    // made the client a user of every address it ever had. Live and last
    // seen are the client's, from any of its sightings.
    query<ClientRow>(
      `SELECT DISTINCT ON (d.site_id, LOWER(c.mac_address))
              d.site_id, c.ip_address AS ip, c.ip_seen_at, LOWER(c.mac_address) AS mac, COALESCE(NULLIF(c.custom_name, ''), c.hostname) AS hostname,
              MAX(c.last_seen) OVER w AS last_seen, bool_or(COALESCE(c.active, FALSE)) OVER w AS active, d.name AS device_name,
              ${OTHER_GEAR_MAC} AS gear
         FROM clients c JOIN devices d ON d.id = c.device_id
        WHERE c.ip_address ~ '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$' AND (c.active OR c.last_seen > NOW() - INTERVAL '1 day')
          -- Managed devices' own MACs (switch and router ports) aren't clients, and those devices'
          -- addresses are read below. Other network gear isn't a client either, but its address is
          -- in use: listed as a device (#729).
          AND NOT ${MANAGED_MAC}
          ${devFilter ? `AND ${devFilter}` : ''}
       WINDOW w AS (PARTITION BY d.site_id, LOWER(c.mac_address))
        ORDER BY d.site_id, LOWER(c.mac_address), ${currentIpOrder('c', 'd')}`),
    query<{ site_id: number | null; id: number; name: string; ip: string }>(
      `SELECT d.site_id, d.id, d.name, split_part(a->>'address', '/', 1) AS ip
         FROM devices d CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.ip_addresses_jsonb, '[]'::jsonb)) a
        ${devFilter ? `WHERE ${devFilter}` : ''}
       UNION SELECT d.site_id, d.id, d.name, d.ip_address FROM devices d ${devFilter ? `WHERE ${devFilter}` : ''}`),
    query<Pool>(`SELECT d.site_id, d.id AS device_id, d.name AS device_name, p.name, p.ranges, p.size, p.used FROM dhcp_pool_usage p JOIN devices d ON d.id = p.device_id ${devFilter ? `WHERE ${devFilter}` : ''}`),
    query<{ id: number; name: string }>(`SELECT id, name FROM sites`),
    routerNetworks6(devFilter),
    query<{ site_id: number | null; id: number; name: string; ip: string }>(
      `SELECT d.site_id, d.id, d.name, split_part(a->>'address', '/', 1) AS ip
         FROM devices d CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.ipv6_addresses_jsonb, '[]'::jsonb)) a
        ${devFilter ? `WHERE ${devFilter}` : ''}`),
    // One row per address and MAC, the latest sighting, named from the same site's Clients list.
    query<Neighbor6>(
      `SELECT DISTINCT ON (n.site_id, n.address, n.mac) n.site_id, host(n.address) AS ip, n.mac, n.seen_at,
              (SELECT COALESCE(NULLIF(c.custom_name, ''), c.hostname) FROM clients c JOIN devices cd ON cd.id = c.device_id
                WHERE LOWER(c.mac_address) = n.mac AND cd.site_id IS NOT DISTINCT FROM n.site_id
                ORDER BY c.last_seen DESC NULLS LAST LIMIT 1) AS hostname,
              COALESCE(d.name, s.name, s.address) AS via
         FROM ipv6_neighbors n
           LEFT JOIN devices d ON d.id = n.device_id AND ${siteCond('d.site_id')}
           LEFT JOIN client_ip_sources s ON s.id = n.source_id AND ${siteCond('s.site_id')}
        WHERE ${siteCond('n.site_id')}
        ORDER BY n.site_id, n.address, n.mac, n.seen_at DESC`, params),
  ]);
  const snmpNets = snmpAll.filter((n) => !isV6(n.cidr));
  const snmpNets6 = snmpAll.filter((n) => isV6(n.cidr));
  return {
    scope, sites, routerNets, snmpNets, stored, reservations, clients, devices, pools, siteNames: new Map(siteRows.map((s) => [s.id, s.name])),
    routerNets6, snmpNets6, devices6, neighbors6,
  };
}

interface SubnetView {
  key: string; site_id: number | null; site_name: string | null; cidr: string;
  /** 6: counts.usable and counts.free mean nothing; counts.used is the addresses in use. */
  family: 4 | 6;
  name: string | null; vlan_id: number | null; gateway: string | null; notes: string | null;
  stored_id: number | null; manual: boolean; hidden: boolean;
  sources: { source: DiscoveredNet['source']; via: string | null; iface: string | null }[];
  pools: { device_id: number; device_name: string; name: string; ranges: string; size: number | null; used: number | null }[];
  counts: { usable: number; used: number; free: number; clients: number; devices: number; reservations: number; pool: number };
  overlaps: string[];
  /** A public network: usually a router's internet uplink. */
  public: boolean;
}

function buildSubnets(d: Awaited<ReturnType<typeof load>>): SubnetView[] {
  const map = new Map<string, SubnetView>();
  const blank = (siteId: number | null, cidr: string): SubnetView => ({
    key: key(siteId, cidr), site_id: siteId, site_name: siteId != null ? d.siteNames.get(siteId) ?? null : null, cidr,
    name: null, vlan_id: null, gateway: null, notes: null, stored_id: null, manual: false, hidden: false, sources: [], pools: [],
    counts: { usable: 0, used: 0, free: 0, clients: 0, devices: 0, reservations: 0, pool: 0 }, overlaps: [],
    public: !isPrivate(cidr), family: 4,
  });
  for (const n of [...d.snmpNets, ...d.routerNets]) {
    const v = map.get(key(n.siteId, n.cidr)) ?? blank(n.siteId, n.cidr);
    // One entry per device or gateway; an SNMP gateway's address wins as the gateway,
    // since a managed switch's address on a subnet is usually just its management IP.
    if (!v.sources.some((x) => x.source === n.source && x.via === n.via)) v.sources.push({ source: n.source, via: n.via, iface: n.iface });
    v.gateway ??= n.gateway;
    v.vlan_id ??= n.vlanId;
    map.set(v.key, v);
  }
  for (const s of d.stored) {
    if (isV6(s.cidr)) continue;
    const v = map.get(key(s.site_id, s.cidr)) ?? blank(s.site_id, s.cidr);
    v.stored_id = s.id; v.manual = s.manual; v.hidden = s.hidden; v.notes = s.notes;
    if (s.manual && !v.sources.some((x) => x.source === 'manual')) v.sources.push({ source: 'manual', via: null, iface: null });
    v.name = s.name ?? v.name; v.vlan_id = s.vlan_id ?? v.vlan_id; v.gateway = s.gateway ?? v.gateway;
    map.set(v.key, v);
  }
  const list = [...map.values()];
  for (const v of list) {
    const used = new Set<number>();
    const add = (ip: string) => { const n = ipToInt(ip); if (n !== null) used.add(n); };
    const same = (siteId: number | null) => siteId === v.site_id;
    if (v.gateway) add(v.gateway);
    const macs = new Set<string>();
    const gear = new Set<string>();
    for (const c of d.clients) if (same(c.site_id) && inSubnet(c.ip, v.cidr)) { if (c.gear) gear.add(c.ip); else macs.add(c.mac); add(c.ip); }
    v.counts.clients = macs.size;
    for (const x of d.devices) if (same(x.site_id) && x.ip && inSubnet(x.ip, v.cidr)) { v.counts.devices++; gear.delete(x.ip); add(x.ip); }
    v.counts.devices += gear.size;
    for (const r of d.reservations) if (same(r.site_id) && !isV6(r.address) && inSubnet(r.address, v.cidr)) { v.counts.reservations++; add(r.address); }
    const ranges: [number, number][] = [];
    for (const p of d.pools) {
      const r = parseRanges(p.ranges);
      const net = parseCidr(v.cidr);
      if (!same(p.site_id) || !net || !r.some(([lo]) => inSubnet(ipToIp(lo), v.cidr))) continue;
      v.pools.push({ device_id: p.device_id, device_name: p.device_name, name: p.name, ranges: p.ranges, size: p.size, used: p.used });
      ranges.push(...r);
    }
    const f = freeSummary(v.cidr, used, ranges);
    v.counts.usable = f.usable; v.counts.used = f.used; v.counts.free = f.free;
    v.counts.pool = ranges.reduce((a, [lo, hi]) => a + (hi - lo + 1), 0);
  }
  for (const a of list) for (const b of list) {
    if (a !== b && overlaps(a.cidr, b.cidr) && a.cidr !== b.cidr) a.overlaps.push(`${b.cidr}${b.site_name ? ` (${b.site_name})` : ''}`);
  }
  return list.sort((a, b) => (a.site_name ?? '').localeCompare(b.site_name ?? '') || (ipToInt(a.cidr.split('/')[0])! - ipToInt(b.cidr.split('/')[0])!));
}

/** IPv6 subnets: the same merge, with the addresses in use counted instead of free ones. */
function buildSubnets6(d: Awaited<ReturnType<typeof load>>): SubnetView[] {
  const map = new Map<string, SubnetView>();
  const blank = (siteId: number | null, cidr: string): SubnetView => ({
    key: key(siteId, cidr), site_id: siteId, site_name: siteId != null ? d.siteNames.get(siteId) ?? null : null, cidr, family: 6,
    name: null, vlan_id: null, gateway: null, notes: null, stored_id: null, manual: false, hidden: false, sources: [], pools: [],
    counts: { usable: 0, used: 0, free: 0, clients: 0, devices: 0, reservations: 0, pool: 0 }, overlaps: [],
    public: !isUla6(parse6(cidr.split('/')[0]) ?? 0n),
  });
  for (const n of [...d.snmpNets6, ...d.routerNets6]) {
    const v = map.get(key(n.siteId, n.cidr)) ?? blank(n.siteId, n.cidr);
    if (!v.sources.some((x) => x.source === n.source && x.via === n.via)) v.sources.push({ source: n.source, via: n.via, iface: n.iface });
    v.gateway ??= n.gateway;
    v.vlan_id ??= n.vlanId;
    map.set(v.key, v);
  }
  for (const s of d.stored) {
    if (!isV6(s.cidr)) continue;
    const v = map.get(key(s.site_id, s.cidr)) ?? blank(s.site_id, s.cidr);
    v.stored_id = s.id; v.manual = s.manual; v.hidden = s.hidden; v.notes = s.notes;
    if (s.manual && !v.sources.some((x) => x.source === 'manual')) v.sources.push({ source: 'manual', via: null, iface: null });
    v.name = s.name ?? v.name; v.vlan_id = s.vlan_id ?? v.vlan_id; v.gateway = s.gateway ?? v.gateway;
    map.set(v.key, v);
  }
  const list = [...map.values()];
  for (const v of list) {
    const used = new Set<string>();
    const same = (siteId: number | null) => siteId === v.site_id;
    if (v.gateway) used.add(v.gateway);
    const macs = new Set<string>();
    for (const n of d.neighbors6) if (same(n.site_id) && inSubnet6(n.ip, v.cidr)) { macs.add(n.mac); used.add(n.ip); }
    v.counts.clients = macs.size;
    for (const x of d.devices6) if (same(x.site_id) && x.ip && inSubnet6(x.ip, v.cidr)) { v.counts.devices++; used.add(x.ip); }
    for (const r of d.reservations) if (same(r.site_id) && isV6(r.address) && inSubnet6(r.address, v.cidr)) { v.counts.reservations++; used.add(r.address); }
    v.counts.used = used.size;
  }
  // Two IPv6 prefixes only overlap by one holding the other, a /64 in its
  // site's /56 or /48, which is the usual plan, not a mistake: not flagged.
  return list.sort((a, b) => (a.site_name ?? '').localeCompare(b.site_name ?? '') || compare6(a.cidr, b.cidr));
}

/** RFC 1918 and CGNAT space; anything else is someone's public range. */
function isPrivate(cidr: string): boolean {
  const n = ipToInt(cidr.split('/')[0]);
  if (n === null) return true;
  const a = n >>> 24; const b = (n >>> 16) & 255;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Recent, distinct-device pairs for conflict checks: a router's own ports differ only in the last byte.
 * Only addresses a client has: network gear can share one on purpose (a redundant pair of firewalls).
 */
function conflictRows(clients: ClientRow[]): { ip: string; mac: string }[] {
  const now = Date.now();
  const recent = clients.filter((c) => inUseNow(c, now));
  const held = new Set(recent.filter((c) => !c.gear).map((c) => `${c.site_id ?? 0}|${c.ip}`));
  return recent
    .filter((c) => held.has(`${c.site_id ?? 0}|${c.ip}`))
    .map((c) => ({ ip: `${c.site_id ?? 0}|${c.ip}`, mac: c.mac.split(':').slice(0, 5).join(':') }));
}

/** The same for IPv6 neighbours seen in the last half hour. */
function conflictRows6(rows: Neighbor6[]): { ip: string; mac: string }[] {
  const cutoff = Date.now() - 30 * 60_000;
  return rows.filter((n) => new Date(n.seen_at).getTime() >= cutoff)
    .map((n) => ({ ip: `${n.site_id ?? 0}|${n.ip}`, mac: n.mac.split(':').slice(0, 5).join(':') }));
}

function ipToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** GET /api/ipam/subnets — every subnet in view, addresses no subnet covers, and problems. */
router.get('/subnets', async (req, res) => {
  const d = await load(req);
  const subnets4 = buildSubnets(d);
  const subnets6 = buildSubnets6(d);
  const subnets = [...subnets4, ...subnets6];
  const unassigned = [
    ...unassignedGroups(d.clients.filter((c) => !c.gear).map((c) => ({ siteId: c.site_id, ip: c.ip })), subnets4.map((s) => ({ siteId: s.site_id, cidr: s.cidr }))),
    ...unassignedGroups6(d.neighbors6.map((n) => ({ siteId: n.site_id, ip: n.ip })), subnets6.map((s) => ({ siteId: s.site_id, cidr: s.cidr }))),
  ].map((g) => ({ ...g, site_name: g.siteId != null ? d.siteNames.get(g.siteId) ?? null : null }));
  const dups = duplicateAddresses([...conflictRows(d.clients), ...conflictRows6(d.neighbors6)]);
  const problems: { kind: string; text: string; cidr?: string; site_id?: number | null }[] = [];
  for (const [k, macs] of dups) {
    const [site, ip] = k.split('|');
    const s = subnets.find((x) => String(x.site_id ?? 0) === site && (isV6(ip) ? x.family === 6 && inSubnet6(ip, x.cidr) : x.family === 4 && inSubnet(ip, x.cidr)));
    problems.push({ kind: 'duplicate', text: `${ip} is in use by ${macs.length} devices right now`, cidr: s?.cidr, site_id: s?.site_id ?? (site === '0' ? null : Number(site)) });
  }
  for (const s of subnets) {
    for (const p of s.pools) if (p.size && p.used != null && p.used / p.size >= 0.9) problems.push({ kind: 'pool', text: `DHCP pool ${p.name} on ${p.device_name} is ${Math.round((p.used / p.size) * 100)}% used`, cidr: s.cidr, site_id: s.site_id });
    if (s.overlaps.length) problems.push({ kind: 'overlap', text: `${s.cidr}${s.site_name ? ` (${s.site_name})` : ''} overlaps ${s.overlaps.join(', ')}`, cidr: s.cidr, site_id: s.site_id });
  }
  for (const r of d.reservations) {
    if (r.source === 'dhcp' && r.on_router === false) problems.push({ kind: 'reservation', text: `The static lease for ${r.address} is gone from ${r.device_name ?? 'its router'}`, site_id: r.site_id });
    else if (r.source === 'dhcp' && r.router_mac && r.mac && r.router_mac !== r.mac) problems.push({ kind: 'reservation', text: `${r.device_name ?? 'The router'} now gives ${r.address} to ${r.router_mac}, not ${r.mac}`, site_id: r.site_id });
  }
  res.json({ subnets, unassigned, problems });
});

/** GET /api/ipam/subnet?site=&cidr= — one subnet's addresses. */
router.get('/subnet', async (req, res) => {
  if (isV6(String(req.query.cidr ?? ''))) return subnet6(req, res);
  const net = parseCidr(String(req.query.cidr ?? ''));
  if (!net) return res.status(400).json({ error: 'cidr must be a subnet such as 192.168.1.0/24' });
  const cidr = cidrText(net);
  const siteId = req.query.site ? Number(req.query.site) : null;
  const d = await load(req);
  if (siteId != null && d.sites && !d.sites.includes(siteId)) return res.status(404).json({ error: 'Subnet not found' });
  const subnet = buildSubnets(d).find((s) => s.site_id === siteId && s.cidr === cidr);
  if (!subnet) return res.status(404).json({ error: 'Subnet not found' });
  const same = (s: number | null) => s === siteId;
  const ranges = subnet.pools.flatMap((p) => parseRanges(p.ranges));
  type Row = { ip: string; kind: string[]; name: string | null; macs: string[]; last_seen: string | null; device_name: string | null; reservation: Reservation | null; in_pool: boolean };
  const rows = new Map<string, Row>();
  const row = (ip: string): Row => {
    let r = rows.get(ip);
    if (!r) { r = { ip, kind: [], name: null, macs: [], last_seen: null, device_name: null, reservation: null, in_pool: inRanges(ipToInt(ip)!, ranges) }; rows.set(ip, r); }
    return r;
  };
  if (subnet.gateway) { const g = row(subnet.gateway); g.kind.push('gateway'); g.name = subnet.sources.find((x) => x.source === 'snmp')?.via ?? null; }
  for (const x of d.devices) if (same(x.site_id) && x.ip && inSubnet(x.ip, cidr)) { const r = row(x.ip); if (!r.kind.includes('device')) r.kind.push('device'); r.name ??= x.name; }
  for (const c of d.clients) if (same(c.site_id) && inSubnet(c.ip, cidr)) {
    const r = row(c.ip); const kind = c.gear ? 'device' : 'client'; if (!r.kind.includes(kind)) r.kind.push(kind);
    r.name ??= c.hostname; if (!r.macs.includes(c.mac)) r.macs.push(c.mac);
    if (c.last_seen && (!r.last_seen || c.last_seen > r.last_seen)) r.last_seen = c.last_seen;
    r.device_name ??= c.device_name;
  }
  for (const rv of d.reservations) if (same(rv.site_id) && inSubnet(rv.address, cidr)) { const r = row(rv.address); r.kind.push('reserved'); r.reservation = rv; r.name ??= rv.name; }
  const list = [...rows.values()].sort((a, b) => ipToInt(a.ip)! - ipToInt(b.ip)!);
  const used = new Set(list.map((r) => ipToInt(r.ip)!));
  const free = freeSummary(cidr, used, ranges, 64);
  const problems: string[] = [];
  for (const r of list) {
    const now = conflictRows(d.clients.filter((c) => same(c.site_id) && c.ip === r.ip));
    if (new Set(now.map((x) => x.mac)).size > 1) problems.push(`${r.ip} is in use by more than one device right now (${r.macs.join(', ')})`);
    if (r.in_pool && (d.devices.some((x) => same(x.site_id) && x.ip === r.ip) || r.reservation?.source === 'mtm')) problems.push(`${r.ip} is a fixed address inside the DHCP pool`);
  }
  const [lo, hi] = hostBounds(net);
  res.json({ subnet, addresses: list, free, problems, first: ipToIp(lo), last: ipToIp(hi) });
});

/** One IPv6 subnet's addresses: gateway, devices, neighbours and reservations; no free ranges, but the next free from ::1. */
async function subnet6(req: Request, res: import('express').Response) {
  const net = parseCidr6(String(req.query.cidr ?? ''));
  if (!net) return res.status(400).json({ error: 'cidr must be a subnet such as 2001:db8:1::/64' });
  const cidr = cidrText6(net);
  const siteId = req.query.site ? Number(req.query.site) : null;
  const d = await load(req);
  if (siteId != null && d.sites && !d.sites.includes(siteId)) return res.status(404).json({ error: 'Subnet not found' });
  const subnet = buildSubnets6(d).find((s) => s.site_id === siteId && s.cidr === cidr);
  if (!subnet) return res.status(404).json({ error: 'Subnet not found' });
  const same = (s: number | null) => s === siteId;
  type Row = { ip: string; kind: string[]; name: string | null; macs: string[]; last_seen: string | null; device_name: string | null; reservation: Reservation | null; in_pool: boolean };
  const rows = new Map<string, Row>();
  const row = (ip: string): Row => {
    const t = text6(parse6(ip)!);
    let r = rows.get(t);
    if (!r) { r = { ip: t, kind: [], name: null, macs: [], last_seen: null, device_name: null, reservation: null, in_pool: false }; rows.set(t, r); }
    return r;
  };
  if (subnet.gateway) { const g = row(subnet.gateway); g.kind.push('gateway'); g.name = subnet.sources.find((x) => x.source === 'snmp')?.via ?? null; }
  for (const x of d.devices6) if (same(x.site_id) && x.ip && inSubnet6(x.ip, cidr)) { const r = row(x.ip); if (!r.kind.includes('device')) r.kind.push('device'); r.name ??= x.name; }
  for (const n of d.neighbors6) if (same(n.site_id) && inSubnet6(n.ip, cidr)) {
    const r = row(n.ip); if (!r.kind.includes('client')) r.kind.push('client');
    r.name ??= n.hostname; if (!r.macs.includes(n.mac)) r.macs.push(n.mac);
    if (!r.last_seen || n.seen_at > r.last_seen) r.last_seen = n.seen_at;
    r.device_name ??= n.via;
  }
  for (const rv of d.reservations) if (same(rv.site_id) && isV6(rv.address) && inSubnet6(rv.address, cidr)) { const r = row(rv.address); r.kind.push('reserved'); r.reservation = rv; r.name ??= rv.name; }
  const list = [...rows.values()].sort((a, b) => compare6(a.ip, b.ip));
  const problems: string[] = [];
  const recent = conflictRows6(d.neighbors6.filter((n) => same(n.site_id)));
  for (const r of list) {
    const macs = new Set(recent.filter((x) => x.ip.endsWith(`|${r.ip}`)).map((x) => x.mac));
    if (macs.size > 1) problems.push(`${r.ip} is in use by more than one device right now (${r.macs.join(', ')})`);
  }
  const nextFree = nextFree6(cidr, new Set(list.map((r) => r.ip)));
  const size = 128 - net.prefix;
  res.json({
    subnet, addresses: list, problems,
    free: { usable: 0, used: list.length, free: 0, freeRanges: [], nextFree },
    first: text6(net.base), last: size >= 128 ? text6((1n << 128n) - 1n) : text6(net.base + (1n << BigInt(size)) - 1n),
  });
}

function checkSite(req: Request, siteId: number | null): string | null {
  const allowed = siteList(writableScope(req));
  if (allowed && (siteId == null || !allowed.includes(siteId))) return 'You can’t change that site';
  return null;
}

/** POST /api/ipam/subnets { site_id, cidr, name?, vlan_id?, gateway?, notes?, hidden? } — add one, or name a discovered one. */
router.post('/subnets', requireWrite, async (req, res) => {
  const b = req.body ?? {};
  const given = String(b.cidr ?? '').trim();
  let cidr: string;
  if (isV6(given)) {
    const n6 = parseCidr6(given);
    if (!n6 || n6.prefix < 16 || n6.prefix > 126) return res.status(400).json({ error: 'An IPv6 subnet is a prefix from /16 to /126, such as 2001:db8:1::/64.' });
    cidr = cidrText6(n6);
  } else {
    const net = parseCidr(given);
    if (!net || net.prefix < 8 || net.prefix > 30) return res.status(400).json({ error: 'A subnet is an IPv4 network from /8 to /30, such as 192.168.1.0/24, or an IPv6 prefix such as 2001:db8:1::/64.' });
    cidr = cidrText(net);
  }
  const siteId = b.site_id == null || b.site_id === '' ? null : Number(b.site_id);
  const denied = checkSite(req, siteId); if (denied) return res.status(403).json({ error: denied });
  const vlan = b.vlan_id == null || b.vlan_id === '' ? null : Number(b.vlan_id);
  if (vlan != null && !(Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094)) return res.status(400).json({ error: 'A VLAN is 1 to 4094.' });
  const gateway = b.gateway ? String(b.gateway).trim() : null;
  if (gateway && !(isV6(cidr) ? inSubnet6(gateway, cidr) : inSubnet(gateway, cidr))) return res.status(400).json({ error: 'The gateway must be an address in the subnet.' });
  const d = await load(req);
  const discovered = [...d.routerNets, ...d.snmpNets, ...d.routerNets6, ...d.snmpNets6].some((x) => x.siteId === siteId && x.cidr === cidr);
  const row = await queryOne(
    `INSERT INTO ipam_subnets (site_id, cidr, name, vlan_id, gateway, notes, manual, hidden) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (COALESCE(site_id, 0), cidr) DO UPDATE SET name = EXCLUDED.name, vlan_id = EXCLUDED.vlan_id, gateway = EXCLUDED.gateway,
       notes = EXCLUDED.notes, hidden = EXCLUDED.hidden, updated_at = NOW()
     RETURNING id`,
    [siteId, cidr, text(b.name, 80), vlan, gateway, text(b.notes, 1000), !discovered, b.hidden === true]);
  return res.status(201).json(row);
});

/** PUT /api/ipam/subnets/:id { name?, vlan_id?, gateway?, notes?, hidden? } */
router.put('/subnets/:id', requireWrite, async (req, res) => {
  const cur = await queryOne<Stored>(`SELECT id, site_id, cidr::text AS cidr FROM ipam_subnets WHERE id = $1`, [Number(req.params.id)]);
  if (!cur) return res.status(404).json({ error: 'Subnet not found' });
  const denied = checkSite(req, cur.site_id); if (denied) return res.status(403).json({ error: denied });
  const b = req.body ?? {};
  const vlan = b.vlan_id == null || b.vlan_id === '' ? null : Number(b.vlan_id);
  if (vlan != null && !(Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094)) return res.status(400).json({ error: 'A VLAN is 1 to 4094.' });
  const gateway = b.gateway ? String(b.gateway).trim() : null;
  if (gateway && !(isV6(cur.cidr) ? inSubnet6(gateway, cur.cidr) : inSubnet(gateway, cur.cidr))) return res.status(400).json({ error: 'The gateway must be an address in the subnet.' });
  await query(`UPDATE ipam_subnets SET name = $2, vlan_id = $3, gateway = $4, notes = $5, hidden = $6, updated_at = NOW() WHERE id = $1`,
    [cur.id, text(b.name, 80), vlan, gateway, text(b.notes, 1000), b.hidden === true]);
  return res.json({ id: cur.id });
});

/** DELETE /api/ipam/subnets/:id — a hand-added subnet goes; a discovered one loses its name and notes. */
router.delete('/subnets/:id', requireWrite, async (req, res) => {
  const cur = await queryOne<Stored>(`SELECT id, site_id FROM ipam_subnets WHERE id = $1`, [Number(req.params.id)]);
  if (!cur) return res.status(404).json({ error: 'Subnet not found' });
  const denied = checkSite(req, cur.site_id); if (denied) return res.status(403).json({ error: denied });
  await query(`DELETE FROM ipam_subnets WHERE id = $1`, [cur.id]);
  return res.status(204).end();
});

/** POST /api/ipam/reservations { site_id, address, mac?, name?, note? } — a reservation kept in MTM. */
router.post('/reservations', requireWrite, async (req, res) => {
  const b = req.body ?? {};
  const raw = String(b.address ?? '').trim();
  const v6 = parse6(raw);
  if (ipToInt(raw) === null && v6 === null) return res.status(400).json({ error: 'The address must be an IPv4 or IPv6 address.' });
  const address = v6 !== null ? text6(v6) : raw;
  const siteId = b.site_id == null || b.site_id === '' ? null : Number(b.site_id);
  const denied = checkSite(req, siteId); if (denied) return res.status(403).json({ error: denied });
  const mac = b.mac ? String(b.mac).trim().toLowerCase().replace(/-/g, ':') : null;
  if (mac && !MAC.test(mac)) return res.status(400).json({ error: 'The MAC address must look like aa:bb:cc:dd:ee:ff.' });
  try {
    const row = await queryOne(
      `INSERT INTO ipam_reservations (site_id, address, mac, name, note, source) VALUES ($1, $2, $3, $4, $5, 'mtm') RETURNING id`,
      [siteId, address, mac, text(b.name, 120), text(b.note, 1000)]);
    return res.status(201).json(row);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: `${address} is already reserved.` });
    throw err;
  }
});

/** PUT /api/ipam/reservations/:id { mac?, name?, note?, accept_router? } — edit, or take the router's current MAC and name. */
router.put('/reservations/:id', requireWrite, async (req, res) => {
  const cur = await queryOne<Reservation>(`SELECT id, site_id, mac, name, router_mac, router_name FROM ipam_reservations WHERE id = $1`, [Number(req.params.id)]);
  if (!cur) return res.status(404).json({ error: 'Reservation not found' });
  const denied = checkSite(req, cur.site_id); if (denied) return res.status(403).json({ error: denied });
  const b = req.body ?? {};
  if (b.accept_router === true) {
    await query(`UPDATE ipam_reservations SET mac = router_mac, name = COALESCE(router_name, name), updated_at = NOW() WHERE id = $1`, [cur.id]);
    return res.json({ id: cur.id });
  }
  const mac = b.mac ? String(b.mac).trim().toLowerCase().replace(/-/g, ':') : null;
  if (mac && !MAC.test(mac)) return res.status(400).json({ error: 'The MAC address must look like aa:bb:cc:dd:ee:ff.' });
  await query(`UPDATE ipam_reservations SET mac = $2, name = $3, note = $4, updated_at = NOW() WHERE id = $1`, [cur.id, mac, text(b.name, 120), text(b.note, 1000)]);
  return res.json({ id: cur.id });
});

/** DELETE /api/ipam/reservations/:id — MTM's copy only; a static lease still on its router comes back at the next poll. */
router.delete('/reservations/:id', requireWrite, async (req, res) => {
  const cur = await queryOne<Reservation>(`SELECT id, site_id FROM ipam_reservations WHERE id = $1`, [Number(req.params.id)]);
  if (!cur) return res.status(404).json({ error: 'Reservation not found' });
  const denied = checkSite(req, cur.site_id); if (denied) return res.status(403).json({ error: denied });
  await query(`DELETE FROM ipam_reservations WHERE id = $1`, [cur.id]);
  return res.status(204).end();
});

export default router;
