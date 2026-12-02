/**
 * Moving addresses from one IPv4 subnet to another (#466): when a bridge's
 * address moves to a new subnet, its DHCP server's network, gateway, DNS
 * server and pool move with it. Each address keeps its place in the subnet
 * (192.168.88.1 in 192.168.88.0/24 is 10.0.5.1 in 10.0.5.0/24), and one that
 * wouldn't fit in the new subnet isn't moved.
 */

export interface Cidr { base: number; prefix: number }

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function ipToInt(ip: string): number | null {
  const m = IPV4.exec(ip.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

const maskOf = (prefix: number) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);

/** "192.168.88.1/24" (an address on it, or the network) as its network. */
export function parseCidr(text: string): Cidr | null {
  const [ip, len, extra] = text.trim().split('/');
  if (extra !== undefined) return null;
  const n = ipToInt(ip);
  const prefix = len === undefined ? 32 : Number(len);
  if (n === null || !/^\d+$/.test(len ?? '32') || prefix < 0 || prefix > 32) return null;
  return { base: (n & maskOf(prefix)) >>> 0, prefix };
}

export const cidrText = (c: Cidr) => `${intToIp(c.base)}/${c.prefix}`;

export function contains(net: Cidr, n: number): boolean {
  return ((n & maskOf(net.prefix)) >>> 0) === net.base;
}

/** An address in `from` at the same place in `to`, or null when it isn't in `from` or doesn't fit in `to`. */
export function moveAddress(ip: string, from: Cidr, to: Cidr): string | null {
  const n = ipToInt(ip);
  if (n === null || !contains(from, n)) return null;
  const moved = (to.base + (n - from.base)) >>> 0;
  return contains(to, moved) ? intToIp(moved) : null;
}

/**
 * A comma list of addresses (a DHCP network's dns-server): those in `from`
 * moved, the rest (8.8.8.8) kept. Null when one in `from` doesn't fit in `to`.
 */
export function moveAddressList(list: string, from: Cidr, to: Cidr): string | null {
  const out: string[] = [];
  for (const item of list.split(',').map((s) => s.trim()).filter(Boolean)) {
    const n = ipToInt(item);
    if (n === null || !contains(from, n)) { out.push(item); continue; }
    const moved = moveAddress(item, from, to);
    if (moved === null) return null;
    out.push(moved);
  }
  return out.join(',');
}

/**
 * A pool's ranges ("192.168.88.10-192.168.88.254,192.168.88.5"), each end
 * moved. Null when any end isn't in `from` or doesn't fit in `to`.
 */
export function moveRanges(ranges: string, from: Cidr, to: Cidr): string | null {
  const out: string[] = [];
  for (const range of ranges.split(',').map((s) => s.trim()).filter(Boolean)) {
    const ends = range.split('-');
    if (ends.length > 2) return null;
    const moved = ends.map((e) => moveAddress(e, from, to));
    if (moved.some((m) => m === null)) return null;
    out.push(moved.join('-'));
  }
  return out.length ? out.join(',') : null;
}

/** A network inside `from` (a DHCP network's address) moved into `to`, or null. */
export function moveNetwork(net: string, from: Cidr, to: Cidr): string | null {
  const c = parseCidr(net);
  if (!c || c.prefix < from.prefix || !contains(from, c.base)) return null;
  const prefix = c.prefix === from.prefix ? to.prefix : c.prefix;
  if (prefix < to.prefix) return null;
  const base = moveAddress(intToIp(c.base), from, to);
  return base === null ? null : `${base}/${prefix}`;
}
