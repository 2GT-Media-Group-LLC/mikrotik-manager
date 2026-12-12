/**
 * IPAM for IPv6, without I/O: the IPv6 side of utils/ipam.ts, on BigInt.
 *
 * An IPv6 subnet has far too many addresses to count free ones, so it's the
 * addresses in use that matter: the gateway, managed devices' own addresses,
 * neighbours (clients) and reservations. "Next free" is the first unused
 * address from ::1 up, which is where hand-set addresses usually go.
 *
 * Link-local (fe80::/10), loopback, unspecified and multicast addresses never
 * make a subnet and are never listed: every interface has a link-local one.
 */
import { expandIpv6 } from './ipv6';
import { vlanFromInterface } from './ipam';

export interface Cidr6 { base: bigint; prefix: number }

const ALL = (1n << 128n) - 1n;

export function parse6(ip: string): bigint | null {
  const g = expandIpv6(ip);
  if (!g) return null;
  return g.reduce((n, x) => (n << 16n) | BigInt(x), 0n);
}

/** Shortest form (RFC 5952): lower case, longest run of zero groups as ::. */
export function text6(n: bigint): string {
  const g: number[] = [];
  for (let i = 7; i >= 0; i--) g.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  let best = -1; let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i; while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i > 1) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

const mask = (prefix: number) => (prefix === 0 ? 0n : (ALL << BigInt(128 - prefix)) & ALL);

export function parseCidr6(s: string): Cidr6 | null {
  const [ip, len, extra] = s.trim().split('/');
  if (extra !== undefined || len === undefined || !/^\d{1,3}$/.test(len)) return null;
  const prefix = Number(len);
  if (prefix > 128) return null;
  const n = parse6(ip);
  if (n === null) return null;
  return { base: n & mask(prefix), prefix };
}

export const cidrText6 = (c: Cidr6) => `${text6(c.base)}/${c.prefix}`;
export const contains6 = (c: Cidr6, n: bigint) => (n & mask(c.prefix)) === c.base;

export function inSubnet6(ip: string, cidr: string): boolean {
  const n = parse6(ip); const c = parseCidr6(cidr);
  return n !== null && !!c && contains6(c, n);
}

export function overlaps6(a: string, b: string): boolean {
  const x = parseCidr6(a); const y = parseCidr6(b);
  if (!x || !y) return false;
  return x.prefix <= y.prefix ? contains6(x, y.base) : contains6(y, x.base);
}

/** An address worth listing: not link-local, loopback, unspecified or multicast. */
export function isListable6(n: bigint): boolean {
  if (n === 0n || n === 1n) return false;
  const top = Number(n >> 112n);
  if ((top & 0xffc0) === 0xfe80) return false; // fe80::/10
  if ((top & 0xff00) === 0xff00) return false; // multicast
  return true;
}

/** Unique local (fc00::/7): private space, like RFC 1918. */
export const isUla6 = (n: bigint) => (Number(n >> 120n) & 0xfe) === 0xfc;

/** The subnet an interface address is on, "2001:db8:1::1/64" → 2001:db8:1::/64, gateway ::1. */
export function network6(address: string): { cidr: string; gateway: string } | null {
  const [ip, len] = address.trim().split('/');
  if (len === undefined) return null;
  const c = parseCidr6(address); const n = parse6(ip);
  if (!c || n === null || !isListable6(n)) return null;
  if (c.prefix < 16 || c.prefix > 126) return null;
  return { cidr: cidrText6(c), gateway: text6(n) };
}

/**
 * The first address from ::1 up that nothing uses, for a new fixed address.
 * Only the first 65,536 are looked at: past that, "next free" means nothing.
 */
export function nextFree6(cidr: string, used: Set<string>): string | null {
  const c = parseCidr6(cidr);
  if (!c) return null;
  const size = 1n << BigInt(128 - c.prefix);
  const last = size > 65_536n ? 65_536n : size - 1n;
  for (let i = 1n; i <= last; i++) {
    const t = text6(c.base + i);
    if (!used.has(t)) return t;
  }
  return null;
}

/** Addresses in no known subnet, grouped into their /64, as IPv4's are into their /24. */
export function unassignedGroups6(
  addresses: { siteId: number | null; ip: string }[], subnets: { siteId: number | null; cidr: string }[],
): { siteId: number | null; cidr: string; count: number }[] {
  const groups = new Map<string, { siteId: number | null; cidr: string; count: number }>();
  for (const a of addresses) {
    const n = parse6(a.ip);
    if (n === null || !isListable6(n)) continue;
    if (subnets.some((s) => s.siteId === a.siteId && inSubnet6(a.ip, s.cidr))) continue;
    const cidr = cidrText6({ base: n & mask(64), prefix: 64 });
    const k = `${a.siteId ?? 0}|${cidr}`;
    const g = groups.get(k) ?? { siteId: a.siteId, cidr, count: 0 };
    g.count++;
    groups.set(k, g);
  }
  return [...groups.values()].sort((x, y) => y.count - x.count);
}

/** Sort key: IPv6 text in address order. */
export const compare6 = (a: string, b: string): number => {
  const x = parse6(a.split('/')[0]) ?? 0n; const y = parse6(b.split('/')[0]) ?? 0n;
  return x < y ? -1 : x > y ? 1 : 0;
};

// ─── SNMP (any brand) ────────────────────────────────────────────────────────

/** IP-MIB ipAddressTable (RFC 4293): ipAddressIfIndex, and ipAddressPrefix, a pointer whose last part is the prefix length. */
export const IP_ADDRESS_IFINDEX = '1.3.6.1.2.1.4.34.1.3';
export const IP_ADDRESS_PREFIX = '1.3.6.1.2.1.4.34.1.5';

/** The IPv6 address in an OID tail of "2.16.<16 octets>" (type 2 = ipv6), or "2.<16 octets>" from agents that leave the length out. */
function v6FromParts(parts: string[]): string | null {
  if (parts[0] !== '2') return null;
  const octets = parts.length === 18 && parts[1] === '16' ? parts.slice(2) : parts.length === 17 ? parts.slice(1) : null;
  if (!octets) return null;
  const b = octets.map(Number);
  if (b.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return text6(n);
}

/** A gateway's own IPv6 networks from ipAddressTable, named by ifName as for IPv4. */
export function gatewayNetworks6(
  ifIndexRows: { oid: string; value: unknown }[], prefixRows: { oid: string; value: unknown }[],
  nameRows: { oid: string; value: unknown }[],
): { cidr: string; gateway: string; iface: string | null; vlanId: number | null }[] {
  const tail = (oid: string, base: string) => (oid.startsWith(base + '.') ? oid.slice(base.length + 1).split('.') : null);
  const prefixes = new Map<string, number>();
  for (const r of prefixRows) {
    const t = tail(r.oid, IP_ADDRESS_PREFIX); if (!t) continue;
    const ip = v6FromParts(t); if (!ip) continue;
    const len = Number(String(r.value ?? '').split('.').pop());
    if (Number.isInteger(len) && len >= 0 && len <= 128) prefixes.set(ip, len);
  }
  const names = new Map<string, string>();
  for (const r of nameRows) {
    const idx = r.oid.split('.').pop();
    const v = Buffer.isBuffer(r.value) ? r.value.toString('latin1') : String(r.value ?? '');
    if (idx && !names.has(idx)) names.set(idx, v.trim());
  }
  const out = new Map<string, { cidr: string; gateway: string; iface: string | null; vlanId: number | null }>();
  for (const r of ifIndexRows) {
    const t = tail(r.oid, IP_ADDRESS_IFINDEX); if (!t) continue;
    const ip = v6FromParts(t); if (!ip) continue;
    const len = prefixes.get(ip); if (len === undefined) continue;
    const net = network6(`${ip}/${len}`); if (!net) continue;
    const iface = names.get(String(r.value)) ?? null;
    if (!out.has(net.cidr)) out.set(net.cidr, { ...net, iface, vlanId: vlanFromInterface(iface) });
  }
  return [...out.values()];
}

/** IPv6 neighbours (MAC → address) from ipNetToPhysicalPhysAddress rows: <ifIndex>.2.16.<addr>. */
export const IP_NET_TO_PHYSICAL_PHYS = '1.3.6.1.2.1.4.35.1.4';
export function neighbors6(rows: { oid: string; value: Buffer | Uint8Array | string | null }[]): { ip: string; mac: string }[] {
  const out: { ip: string; mac: string }[] = [];
  for (const r of rows) {
    if (!r.oid.startsWith(IP_NET_TO_PHYSICAL_PHYS + '.')) continue;
    const parts = r.oid.slice(IP_NET_TO_PHYSICAL_PHYS.length + 1).split('.');
    const ip = v6FromParts(parts.slice(1));
    if (!ip || !isListable6(parse6(ip)!)) continue;
    const bytes = r.value == null ? Buffer.alloc(0) : typeof r.value === 'string' ? Buffer.from(r.value, 'binary') : Buffer.from(r.value);
    if (bytes.length !== 6 || bytes.every((b) => b === 0) || (bytes[0] & 1)) continue;
    out.push({ ip, mac: [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(':') });
  }
  return out;
}
