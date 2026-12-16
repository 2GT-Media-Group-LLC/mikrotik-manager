/**
 * IP address management (IPAM): subnets and the addresses in them, worked out
 * from what the manager already knows. Pure, so it can be tested without a
 * database or a network.
 *
 * Subnets come from three places, merged by site and network:
 *  - managed routers' own interface addresses (192.168.88.1/24 on a bridge
 *    means 192.168.88.0/24, gateway .1);
 *  - SNMP gateways (any brand: the standard IP-MIB address table), for
 *    networks a third-party firewall or router owns;
 *  - subnets added by hand, which also hold the name, VLAN and notes for a
 *    discovered one.
 * IPv4 only for now.
 */
import { ipToInt, intToIp, parseCidr, cidrText, contains, type Cidr } from './ipv4Renumber';

export type SubnetSource = 'router' | 'snmp' | 'manual';

export interface DiscoveredNet {
  siteId: number | null;
  cidr: string;
  gateway: string | null;
  vlanId: number | null;
  source: SubnetSource;
  /** Device or SNMP source name, and the interface, for "where it's from". */
  via: string | null;
  iface: string | null;
}

/** Addresses that never make a subnet: loopback, link-local, unspecified, host routes. */
export function networkOf(address: string): { cidr: string; gateway: string } | null {
  const [ip, len] = address.trim().split('/');
  const n = ipToInt(ip);
  const net = parseCidr(address);
  if (n === null || !net || len === undefined) return null;
  if (net.prefix >= 31 || net.prefix < 8) return null;
  const first = n >>> 24;
  if (first === 127 || first === 0 || first >= 224) return null;
  if ((n >>> 16) === ((169 << 8) | 254)) return null;
  return { cidr: cidrText(net), gateway: ip };
}

/**
 * The VLAN an interface name implies, across vendors: RouterOS "vlan10",
 * "vlan-10", Linux and EdgeOS "eth0.10", "switch0.10", UniFi "br10",
 * pfSense/OPNsense "igb0.10", "lan_vlan10". Null when the name says nothing.
 */
export function vlanFromInterface(name: string | null | undefined): number | null {
  const s = (name ?? '').trim();
  if (!s) return null;
  const m = /vlan[-_ ]?(\d{1,4})\b/i.exec(s) ?? /\.(\d{1,4})$/.exec(s) ?? /^br(\d{1,4})$/i.exec(s);
  if (!m) return null;
  const v = Number(m[1]);
  return v >= 1 && v <= 4094 ? v : null;
}

/** RouterOS pool ranges, "10.0.0.10-10.0.0.200,10.0.0.250", as integer pairs. */
export function parseRanges(ranges: string | null | undefined): [number, number][] {
  const out: [number, number][] = [];
  for (const part of (ranges ?? '').split(',')) {
    const [a, b] = part.trim().split('-').map((x) => x.trim());
    const lo = ipToInt(a ?? '');
    const hi = b ? ipToInt(b) : lo;
    if (lo !== null && hi !== null && hi >= lo) out.push([lo, hi]);
  }
  return out;
}

export function inRanges(n: number, ranges: [number, number][]): boolean {
  return ranges.some(([lo, hi]) => n >= lo && n <= hi);
}

/** First and last usable host of a subnet (the whole range for /31 and /32). */
export function hostBounds(net: Cidr): [number, number] {
  const size = 2 ** (32 - net.prefix);
  if (net.prefix >= 31) return [net.base, net.base + size - 1];
  return [net.base + 1, net.base + size - 2];
}

export interface FreeSummary {
  usable: number;
  used: number;
  free: number;
  /** Free runs outside the DHCP pools, "a" or "a–b", at most `maxRanges`. */
  freeRanges: string[];
  /** The first free address outside any pool, for a new fixed address. */
  nextFree: string | null;
}

/**
 * What's left in a subnet once the used addresses (devices, clients,
 * reservations) and the DHCP pools are taken out. Pools aren't free for a
 * fixed address, but they aren't "used" either.
 */
export function freeSummary(cidr: string, used: Set<number>, pools: [number, number][], maxRanges = 12): FreeSummary {
  const net = parseCidr(cidr);
  if (!net) return { usable: 0, used: 0, free: 0, freeRanges: [], nextFree: null };
  const [lo, hi] = hostBounds(net);
  const usable = hi - lo + 1;
  let usedIn = 0;
  for (const n of used) if (n >= lo && n <= hi) usedIn++;
  // Walk the subnet once; a /16 is 65k steps, fine. Bigger subnets are summarised by count only.
  const freeRanges: string[] = [];
  let nextFree: string | null = null;
  let free = 0;
  if (usable <= 65536) {
    let runStart: number | null = null;
    const close = (end: number) => {
      if (runStart === null) return;
      if (freeRanges.length < maxRanges) freeRanges.push(runStart === end ? intToIp(runStart) : `${intToIp(runStart)}–${intToIp(end)}`);
      runStart = null;
    };
    for (let n = lo; n <= hi; n++) {
      const taken = used.has(n) || inRanges(n, pools);
      if (!taken) {
        free++;
        if (nextFree === null) nextFree = intToIp(n);
        if (runStart === null) runStart = n;
      } else {
        close(n - 1);
      }
    }
    close(hi);
  } else {
    let poolSize = 0;
    for (const [a, b] of pools) poolSize += Math.max(0, Math.min(b, hi) - Math.max(a, lo) + 1);
    free = Math.max(0, usable - usedIn - poolSize);
  }
  return { usable, used: usedIn, free, freeRanges, nextFree };
}

/** Do two subnets overlap? */
export function overlaps(a: string, b: string): boolean {
  const x = parseCidr(a); const y = parseCidr(b);
  if (!x || !y) return false;
  return x.prefix <= y.prefix ? contains(x, y.base) : contains(y, x.base);
}

/** Is `ip` inside `cidr`? */
export function inSubnet(ip: string, cidr: string): boolean {
  const n = ipToInt(ip); const net = parseCidr(cidr);
  return n !== null && !!net && contains(net, n);
}

/**
 * Client addresses that fall in no known subnet, grouped into their /24 so
 * each group can become a subnet with one click.
 */
export function unassignedGroups(
  addresses: { siteId: number | null; ip: string }[], subnets: { siteId: number | null; cidr: string }[],
): { siteId: number | null; cidr: string; count: number }[] {
  const groups = new Map<string, { siteId: number | null; cidr: string; count: number }>();
  for (const a of addresses) {
    const n = ipToInt(a.ip);
    if (n === null) continue;
    if (subnets.some((s) => s.siteId === a.siteId && inSubnet(a.ip, s.cidr))) continue;
    const cidr = `${intToIp((n & 0xffffff00) >>> 0)}/24`;
    const key = `${a.siteId ?? 0}|${cidr}`;
    const g = groups.get(key) ?? { siteId: a.siteId, cidr, count: 0 };
    g.count++;
    groups.set(key, g);
  }
  return [...groups.values()].sort((x, y) => y.count - x.count);
}

/**
 * Whether a client counts as using its address right now, for the duplicate
 * check: seen in the last half hour, and the address confirmed in that time
 * too (#628). A row whose address nothing has confirmed since (no
 * ip_seen_at, or an old one) only remembers it.
 */
export function inUseNow(c: { active: boolean; last_seen: string | null; ip_seen_at: string | null }, now = Date.now()): boolean {
  const cutoff = now - 30 * 60_000;
  const t = (v: string | null) => (v ? new Date(v).getTime() : NaN);
  return c.active && t(c.last_seen) >= cutoff && t(c.ip_seen_at) >= cutoff;
}

/** Addresses seen with more than one MAC: likely a conflict. */
export function duplicateAddresses(rows: { ip: string; mac: string }[]): Map<string, string[]> {
  const byIp = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.ip || !r.mac) continue;
    const set = byIp.get(r.ip) ?? new Set<string>();
    set.add(r.mac.toLowerCase());
    byIp.set(r.ip, set);
  }
  const out = new Map<string, string[]>();
  for (const [ip, macs] of byIp) if (macs.size > 1) out.set(ip, [...macs].sort());
  return out;
}

export const IP_AD_ENT_IFINDEX = '1.3.6.1.2.1.4.20.1.2';
export const IP_AD_ENT_NETMASK = '1.3.6.1.2.1.4.20.1.3';
export const IF_NAME = '1.3.6.1.2.1.31.1.1.1.1';
export const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';

const maskToPrefix = (mask: string): number | null => {
  const n = ipToInt(mask);
  if (n === null) return null;
  const bits = n.toString(2).padStart(32, '0');
  if (!/^1*0*$/.test(bits)) return null;
  const zero = bits.indexOf('0');
  return zero === -1 ? 32 : zero;
};

const asText = (v: unknown): string => (Buffer.isBuffer(v) ? v.toString('latin1') : String(v ?? ''));

/**
 * A gateway's own IPv4 networks from the standard IP-MIB address table
 * (ipAdEntIfIndex, ipAdEntNetMask), named by IF-MIB ifName (or ifDescr).
 * Works for any SNMP router or firewall: UniFi, pfSense, OPNsense, Fortinet,
 * Cisco, plain Linux.
 */
export function gatewayNetworks(
  ifIndexRows: { oid: string; value: unknown }[], maskRows: { oid: string; value: unknown }[],
  nameRows: { oid: string; value: unknown }[],
): { cidr: string; gateway: string; iface: string | null; vlanId: number | null }[] {
  const tail = (oid: string, prefix: string) => oid.startsWith(prefix + '.') ? oid.slice(prefix.length + 1) : null;
  const masks = new Map<string, string>();
  for (const r of maskRows) {
    const ip = tail(r.oid, IP_AD_ENT_NETMASK);
    if (ip) masks.set(ip, Buffer.isBuffer(r.value) && r.value.length === 4 ? [...r.value].join('.') : asText(r.value));
  }
  const names = new Map<string, string>();
  for (const r of nameRows) {
    const idx = r.oid.split('.').pop();
    if (idx && !names.has(idx)) names.set(idx, asText(r.value).trim());
  }
  const out = new Map<string, { cidr: string; gateway: string; iface: string | null; vlanId: number | null }>();
  for (const r of ifIndexRows) {
    const ip = tail(r.oid, IP_AD_ENT_IFINDEX);
    if (!ip) continue;
    const prefix = maskToPrefix(masks.get(ip) ?? '');
    if (prefix === null) continue;
    const net = networkOf(`${ip}/${prefix}`);
    if (!net) continue;
    const iface = names.get(String(r.value)) ?? null;
    if (!out.has(net.cidr)) out.set(net.cidr, { ...net, iface, vlanId: vlanFromInterface(iface) });
  }
  return [...out.values()];
}
