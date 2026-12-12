import { Router, type Request } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite, writableScope } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteList, siteScopeDevices } from '../utils/siteScope';
import { routerNetworks, snmpNetworks } from '../services/ipam';
import {
  parseRanges, freeSummary, overlaps, inSubnet, unassignedGroups, duplicateAddresses, inRanges, hostBounds,
  type DiscoveredNet,
} from '../utils/ipam';
import { ipToInt, parseCidr, cidrText } from '../utils/ipv4Renumber';
import { INFRA_MAC } from '../utils/clientPorts';

/**
 * IPAM (Inventory → IPAM): subnets discovered from managed routers and SNMP
 * gateways or added by hand, the addresses in each, and reservations (MTM's
 * own and copies of routers' static DHCP leases). IPv4 for now.
 */
const router = Router();
router.use(requireAuth);

type Stored = { id: number; site_id: number | null; cidr: string; name: string | null; vlan_id: number | null; gateway: string | null; notes: string | null; manual: boolean; hidden: boolean };
type Reservation = { id: number; site_id: number | null; address: string; mac: string | null; name: string | null; note: string | null; source: 'mtm' | 'dhcp'; device_id: number | null; device_name: string | null; dhcp_server: string | null; on_router: boolean | null; router_mac: string | null; router_name: string | null; seen_at: string | null };
type ClientRow = { site_id: number | null; ip: string; mac: string; hostname: string | null; last_seen: string | null; active: boolean; device_name: string };
type Pool = { site_id: number | null; device_id: number; device_name: string; name: string; ranges: string; size: number | null; used: number | null };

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
  const [routerNets, snmpNets, stored, reservations, clients, devices, pools, siteRows] = await Promise.all([
    routerNetworks(devFilter),
    snmpNetworks(sites),
    query<Stored>(`SELECT id, site_id, cidr::text AS cidr, name, vlan_id, host(gateway) AS gateway, notes, manual, hidden FROM ipam_subnets WHERE ${sites ? 'site_id = ANY($1::int[])' : 'TRUE'}`, params),
    query<Reservation>(
      `SELECT r.id, r.site_id, host(r.address) AS address, r.mac, r.name, r.note, r.source, r.device_id, d.name AS device_name,
              r.dhcp_server, r.on_router, r.router_mac, r.router_name, r.seen_at
         FROM ipam_reservations r LEFT JOIN devices d ON d.id = r.device_id WHERE ${siteCond('r.site_id')}`, params),
    query<ClientRow>(
      `SELECT d.site_id, c.ip_address AS ip, LOWER(c.mac_address) AS mac, COALESCE(NULLIF(c.custom_name, ''), c.hostname) AS hostname,
              c.last_seen, c.active, d.name AS device_name
         FROM clients c JOIN devices d ON d.id = c.device_id
        WHERE c.ip_address ~ '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$' AND (c.active OR c.last_seen > NOW() - INTERVAL '1 day')
          -- Network gear's own MACs (switch and router ports) aren't clients, as on the Clients page.
          AND NOT ${INFRA_MAC}
          ${devFilter ? `AND ${devFilter}` : ''}`),
    query<{ site_id: number | null; id: number; name: string; ip: string }>(
      `SELECT d.site_id, d.id, d.name, split_part(a->>'address', '/', 1) AS ip
         FROM devices d CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.ip_addresses_jsonb, '[]'::jsonb)) a
        ${devFilter ? `WHERE ${devFilter}` : ''}
       UNION SELECT d.site_id, d.id, d.name, d.ip_address FROM devices d ${devFilter ? `WHERE ${devFilter}` : ''}`),
    query<Pool>(`SELECT d.site_id, d.id AS device_id, d.name AS device_name, p.name, p.ranges, p.size, p.used FROM dhcp_pool_usage p JOIN devices d ON d.id = p.device_id ${devFilter ? `WHERE ${devFilter}` : ''}`),
    query<{ id: number; name: string }>(`SELECT id, name FROM sites`),
  ]);
  return { scope, sites, routerNets, snmpNets, stored, reservations, clients, devices, pools, siteNames: new Map(siteRows.map((s) => [s.id, s.name])) };
}

interface SubnetView {
  key: string; site_id: number | null; site_name: string | null; cidr: string;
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
    public: !isPrivate(cidr),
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
    for (const c of d.clients) if (same(c.site_id) && inSubnet(c.ip, v.cidr)) { macs.add(c.mac); add(c.ip); }
    v.counts.clients = macs.size;
    for (const x of d.devices) if (same(x.site_id) && x.ip && inSubnet(x.ip, v.cidr)) { v.counts.devices++; add(x.ip); }
    for (const r of d.reservations) if (same(r.site_id) && inSubnet(r.address, v.cidr)) { v.counts.reservations++; add(r.address); }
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

/** RFC 1918 and CGNAT space; anything else is someone's public range. */
function isPrivate(cidr: string): boolean {
  const n = ipToInt(cidr.split('/')[0]);
  if (n === null) return true;
  const a = n >>> 24; const b = (n >>> 16) & 255;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Recent, distinct-device pairs for conflict checks: a router's own ports differ only in the last byte. */
function conflictRows(clients: ClientRow[]): { ip: string; mac: string }[] {
  const cutoff = Date.now() - 30 * 60_000;
  return clients
    .filter((c) => c.active && c.last_seen && new Date(c.last_seen).getTime() >= cutoff)
    .map((c) => ({ ip: `${c.site_id ?? 0}|${c.ip}`, mac: c.mac.split(':').slice(0, 5).join(':') }));
}

function ipToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** GET /api/ipam/subnets — every subnet in view, addresses no subnet covers, and problems. */
router.get('/subnets', async (req, res) => {
  const d = await load(req);
  const subnets = buildSubnets(d);
  const unassigned = unassignedGroups(d.clients.map((c) => ({ siteId: c.site_id, ip: c.ip })), subnets.map((s) => ({ siteId: s.site_id, cidr: s.cidr })))
    .map((g) => ({ ...g, site_name: g.siteId != null ? d.siteNames.get(g.siteId) ?? null : null }));
  const dups = duplicateAddresses(conflictRows(d.clients));
  const problems: { kind: string; text: string; cidr?: string; site_id?: number | null }[] = [];
  for (const [k, macs] of dups) {
    const [site, ip] = k.split('|');
    const s = subnets.find((x) => String(x.site_id ?? 0) === site && inSubnet(ip, x.cidr));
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
    const r = row(c.ip); if (!r.kind.includes('client')) r.kind.push('client');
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
    if (r.in_pool && (r.kind.includes('device') || r.reservation?.source === 'mtm')) problems.push(`${r.ip} is a fixed address inside the DHCP pool`);
  }
  const [lo, hi] = hostBounds(net);
  res.json({ subnet, addresses: list, free, problems, first: ipToIp(lo), last: ipToIp(hi) });
});

function checkSite(req: Request, siteId: number | null): string | null {
  const allowed = siteList(writableScope(req));
  if (allowed && (siteId == null || !allowed.includes(siteId))) return 'You can’t change that site';
  return null;
}

/** POST /api/ipam/subnets { site_id, cidr, name?, vlan_id?, gateway?, notes?, hidden? } — add one, or name a discovered one. */
router.post('/subnets', requireWrite, async (req, res) => {
  const b = req.body ?? {};
  const net = parseCidr(String(b.cidr ?? ''));
  if (!net || net.prefix < 8 || net.prefix > 30) return res.status(400).json({ error: 'A subnet is an IPv4 network from /8 to /30, such as 192.168.1.0/24.' });
  const siteId = b.site_id == null || b.site_id === '' ? null : Number(b.site_id);
  const denied = checkSite(req, siteId); if (denied) return res.status(403).json({ error: denied });
  const vlan = b.vlan_id == null || b.vlan_id === '' ? null : Number(b.vlan_id);
  if (vlan != null && !(Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094)) return res.status(400).json({ error: 'A VLAN is 1 to 4094.' });
  const gateway = b.gateway ? String(b.gateway).trim() : null;
  if (gateway && !inSubnet(gateway, cidrText(net))) return res.status(400).json({ error: 'The gateway must be an address in the subnet.' });
  const d = await load(req);
  const discovered = [...d.routerNets, ...d.snmpNets].some((x) => x.siteId === siteId && x.cidr === cidrText(net));
  const row = await queryOne(
    `INSERT INTO ipam_subnets (site_id, cidr, name, vlan_id, gateway, notes, manual, hidden) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (COALESCE(site_id, 0), cidr) DO UPDATE SET name = EXCLUDED.name, vlan_id = EXCLUDED.vlan_id, gateway = EXCLUDED.gateway,
       notes = EXCLUDED.notes, hidden = EXCLUDED.hidden, updated_at = NOW()
     RETURNING id`,
    [siteId, cidrText(net), text(b.name, 80), vlan, gateway, text(b.notes, 1000), !discovered, b.hidden === true]);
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
  if (gateway && !inSubnet(gateway, cur.cidr)) return res.status(400).json({ error: 'The gateway must be an address in the subnet.' });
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
  const address = String(b.address ?? '').trim();
  if (ipToInt(address) === null) return res.status(400).json({ error: 'The address must be an IPv4 address.' });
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
