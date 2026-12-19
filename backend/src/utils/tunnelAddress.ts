/**
 * The tunnel address a new remote site gets (#567): the first free one in the
 * subnet of the hub's WireGuard interface.
 *
 * Free means not the hub's own address, not the network or broadcast address
 * (a /31 has neither, RFC 3021), and not inside anything in `taken`: the
 * allowed addresses of the interface's peers, other addresses on the hub, and
 * the addresses other remote sites were given. A peer that allows the whole
 * subnet or more takes all of it: the manager doesn't guess which of its
 * addresses are really in use. IPv4 only for now.
 */
import { cidrText, intToIp, ipToInt, parseCidr } from './ipv4Renumber';

export type TunnelPick =
  | { ok: true; address: string; prefix: number; cidr: string; hubAddress: string; network: string }
  | { ok: false; status: 400 | 409; error: string };

/** A RouterOS allowed-address list ("10.255.0.2/32,192.168.10.0/24") as its entries. */
export function allowedAddresses(list: string | undefined | null): string[] {
  return (list ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * The next free site address in the subnet of `hubCidr` (the hub's address on
 * the interface, "10.255.0.1/24"). `taken` holds addresses ("10.255.0.5") and
 * networks ("10.255.0.8/29"); an /ip/address entry must be passed without its
 * prefix, or its whole subnet counts as taken. IPv6 entries are ignored.
 */
export function nextFreeTunnelAddress(hubCidr: string, taken: readonly string[]): TunnelPick {
  const text = hubCidr.trim();
  if (text.includes(':')) {
    return { ok: false, status: 400, error: "IPv6 tunnel addresses aren't supported yet. Give the hub's WireGuard interface an IPv4 address, such as 10.255.0.1/24." };
  }
  const [ip, len] = text.split('/');
  const net = len === undefined ? null : parseCidr(text);
  const hub = ipToInt(ip ?? '');
  if (!net || hub === null) {
    return { ok: false, status: 400, error: `"${hubCidr}" isn't an IPv4 address with a prefix, such as 10.255.0.1/24.` };
  }
  if (net.prefix === 32) {
    return { ok: false, status: 400, error: `The hub's tunnel address ${text} leaves no room for sites. Give its WireGuard interface a subnet, such as ${ip}/24.` };
  }
  const size = 2 ** (32 - net.prefix);
  let first = net.base;
  let last = net.base + size - 1;
  if (net.prefix <= 30) { first++; last--; }

  // What's taken, as ranges, sorted: the first gap from `first` is the answer.
  const ranges: [number, number][] = [[hub, hub]];
  for (const entry of taken) {
    if (entry.includes(':')) continue;
    const c = parseCidr(entry);
    if (!c) continue;
    ranges.push([c.base, c.base + 2 ** (32 - c.prefix) - 1]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let candidate = first;
  for (const [start, end] of ranges) {
    if (candidate > last) break;
    if (end < candidate) continue;
    if (start > candidate) break;
    candidate = end + 1;
  }
  if (candidate > last) {
    return {
      ok: false, status: 409,
      error: `Every address in ${cidrText(net)} is taken (by the hub, its peers or other remote sites). Give the hub a larger tunnel subnet, or remove a site you no longer need.`,
    };
  }
  const address = intToIp(candidate);
  return { ok: true, address, prefix: net.prefix, cidr: `${address}/${net.prefix}`, hubAddress: ip, network: cidrText(net) };
}
