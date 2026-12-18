import type { LinkRow, TopoDevice } from './buildTopology';
import { addressIndex } from './ospfLinks';
import { tunnelBase } from '../../utils/ipsecSetup';

/**
 * Links from tunnels' settings (#627). Neighbour discovery only crosses a
 * tunnel that carries layer 2 (EoIP), and OSPF only where it runs; a
 * policy-based IPsec tunnel has no interface at all. So a tunnel is a link
 * when its far end can be named from what the slow poll read:
 *
 *  - an IPsec peer's, EoIP's, GRE's or IPIP's remote address, or a WireGuard
 *    peer's endpoint or a single-host allowed address, that is an address of
 *    another managed device;
 *  - an IPsec tunnel the manager set up itself, whose two ends it knows, even
 *    through NAT where neither end's address is on the other;
 *  - a GRE, IPIP or EoIP tunnel whose remote address is on no managed device
 *    (behind NAT, or an IPv6 endpoint the poll doesn't list), when its own
 *    interface's address shares a subnet with exactly one other device's
 *    tunnel of the same kind: 10.255.0.1/30 and 10.255.0.2/30 (#627).
 *
 * Only between two managed devices on the map: one link per tunnel, both
 * ends' names merged where both report it. It's up when either end says so.
 */

export type TunnelEndKind = 'ipsec' | 'eoip' | 'gre' | 'ipip' | 'wireguard';

export interface TunnelEndRow {
  device_id: number;
  kind: TunnelEndKind;
  /** The interface (EoIP, GRE, IPIP, WireGuard) or the IPsec peer's name. */
  name: string;
  /** The far end's address; a WireGuard peer's endpoint, as host:port. */
  remote: string | null;
  /** A WireGuard peer's allowed addresses, comma-separated. */
  allowed?: string | null;
  up: boolean;
}

/** An IPsec tunnel the manager set up (ipsec_tunnels). */
export interface MtmTunnelRow { name: string; a_device_id: number | null; b_device_id: number | null }

export type TunnelLink = LinkRow & { link_state: 'up' | 'down' | null };

const LABEL: Record<TunnelEndKind, string> = { ipsec: 'IPsec', eoip: 'EoIP', gre: 'GRE', ipip: 'IPIP', wireguard: 'WireGuard' };
/** As RouterOS types the interface, so the map knows a tunnel from a cable. */
const TYPE: Record<TunnelEndKind, string> = { ipsec: 'ipsec', eoip: 'eoip', gre: 'gre-tunnel', ipip: 'ipip-tunnel', wireguard: 'wg' };

const bare = (a: string) => a.split('/')[0].trim().toLowerCase();

/** Where a row's far end can be: its remote address, and a WireGuard peer's single hosts. */
export function farAddresses(r: Pick<TunnelEndRow, 'remote' | 'allowed'>): string[] {
  const out: string[] = [];
  const remote = (r.remote ?? '').trim();
  if (remote) {
    const v4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(remote);
    const v6 = /^\[([0-9a-f:.]+)\](?::\d+)?$/i.exec(remote);
    if (v4) out.push(v4[1]);
    else if (v6) out.push(v6[1]);
    else {
      // An IPv6 address with ":port" on the end, or one without; a DNS name matches nothing.
      out.push(remote);
      const noPort = remote.replace(/:\d+$/, '');
      if (noPort !== remote) out.push(noPort);
    }
  }
  for (const a of (r.allowed ?? '').split(',')) {
    const t = a.trim();
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(t);
    if (!m) continue;
    const len = m[2] === undefined ? null : Number(m[2]);
    // A host: a network (or 0.0.0.0/0) behind the peer says nothing about which device it is.
    if (len === null || len === 32 || len === 128) out.push(m[1]);
  }
  return out.map(bare).filter((a) => a && a !== '0.0.0.0' && a !== '::');
}

const v4 = (a: string): number | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.some((x) => x > 255) ? null : ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
};

/** An interface's IPv4 subnets ("10.255.0.0/30"), from a device's address list; /31 and /32 as the address. */
export function interfaceSubnets(device: TopoDevice | undefined, iface: string): string[] {
  if (!device || !Array.isArray(device.ip_addresses_jsonb)) return [];
  const out: string[] = [];
  for (const e of device.ip_addresses_jsonb as { address?: unknown; interface?: unknown; network?: unknown }[]) {
    if (!e || typeof e !== 'object' || e.interface !== iface || typeof e.address !== 'string') continue;
    const [addr, lenText] = e.address.split('/');
    const len = lenText === undefined ? 32 : Number(lenText);
    const ip = v4(addr.trim());
    if (ip == null || !Number.isInteger(len) || len < 8 || len > 32) continue;
    if (len >= 31) {
      // Point to point: the pair is the address and its peer (RouterOS "network"), in either order.
      const peer = typeof e.network === 'string' ? v4(e.network.trim()) : null;
      if (peer != null && peer !== ip) out.push(`p2p:${Math.min(ip, peer)}-${Math.max(ip, peer)}`);
      else if (len === 31) out.push(`${(ip & ~1) >>> 0}/31`);
      continue;
    }
    const mask = (~0 << (32 - len)) >>> 0;
    out.push(`${(ip & mask) >>> 0}/${len}`);
  }
  return out;
}

export function tunnelTopologyLinks(rows: TunnelEndRow[], mtm: MtmTunnelRow[], devices: TopoDevice[]): TunnelLink[] {
  const inView = new Map(devices.map((d) => [d.id, d]));
  const byAddress = addressIndex(devices);
  // Each GRE/IPIP/EoIP subnet's devices, by its kind: the fallback when the remote address names none (#627).
  const bySubnet = new Map<string, Set<number>>();
  const subnetsOf = (r: TunnelEndRow) => (r.kind === 'gre' || r.kind === 'ipip' || r.kind === 'eoip')
    ? interfaceSubnets(inView.get(r.device_id), r.name).map((n) => `${r.kind}:${n}`) : [];
  for (const r of rows) {
    for (const n of subnetsOf(r)) bySubnet.set(n, (bySubnet.get(n) ?? new Set<number>()).add(r.device_id));
  }
  const links: TunnelLink[] = [];
  let n = 0;
  const link = (from: number, to: number, kind: TunnelEndKind, fromName: string | null, toName: string | null, state: TunnelLink['link_state']): TunnelLink => ({
    id: -(3_000_000 + n++), from_device_id: from, to_device_id: to, from_interface: fromName, to_interface: toName,
    neighbor_address: null, neighbor_identity: null, neighbor_platform: LABEL[kind], neighbor_mac: null,
    stp_role: null, stp_state: null, bridge_name: null, neighbor_caps: 'router', link_type: 'tunnel', discovered_by: null,
    from_device_name: inView.get(from)?.name ?? null, to_device_name: inView.get(to)?.name ?? null,
    from_interface_type: TYPE[kind], link_state: state,
  });
  const used = new Set<TunnelEndRow>();

  // The manager's own IPsec tunnels: both ends known, whatever NAT is between them.
  for (const t of mtm) {
    const a = t.a_device_id; const b = t.b_device_id;
    if (a == null || b == null || a === b || !inView.has(a) || !inView.has(b)) continue;
    const base = tunnelBase(t.name);
    // Its peers (and a route-based tunnel's GRE interfaces) are mtm-<name>, mtm-<name>-2.
    const ours = rows.filter((r) => (r.device_id === a || r.device_id === b) && (r.kind === 'ipsec' || r.kind === 'gre')
      && (r.name === base || r.name.startsWith(`${base}-`)));
    ours.forEach((r) => used.add(r));
    links.push(link(a, b, 'ipsec', t.name, null, ours.length ? (ours.some((r) => r.up) ? 'up' : 'down') : null));
  }

  // Everything else, by address: each end's rows towards the other, paired in order.
  const ends = new Map<string, { lo: TunnelEndRow[]; hi: TunnelEndRow[]; lo_id: number; hi_id: number; kind: TunnelEndKind }>();
  for (const r of rows) {
    if (used.has(r) || !inView.has(r.device_id)) continue;
    let to: number | undefined;
    for (const a of farAddresses(r)) {
      const id = byAddress.get(a);
      if (id != null && id !== r.device_id) { to = id; break; }
    }
    if (to == null) {
      for (const n of subnetsOf(r)) {
        const others = [...(bySubnet.get(n) ?? [])].filter((id) => id !== r.device_id);
        // Exactly one other device: a subnet three tunnels share says nothing about which is the far end.
        if (others.length === 1) { to = others[0]; break; }
      }
    }
    if (to == null || !inView.has(to)) continue;
    const [lo, hi] = r.device_id < to ? [r.device_id, to] : [to, r.device_id];
    const k = `${lo}-${hi}-${r.kind}`;
    const e = ends.get(k) ?? { lo: [], hi: [], lo_id: lo, hi_id: hi, kind: r.kind };
    (r.device_id === lo ? e.lo : e.hi).push(r);
    ends.set(k, e);
  }
  for (const e of ends.values()) {
    const count = Math.max(e.lo.length, e.hi.length);
    for (let i = 0; i < count; i++) {
      const x = e.lo[i]; const y = e.hi[i];
      const state = (x?.up || y?.up) ? 'up' : 'down';
      links.push(x
        ? link(e.lo_id, e.hi_id, e.kind, x.name, y?.name ?? null, state)
        : link(e.hi_id, e.lo_id, e.kind, y!.name, null, state));
    }
  }
  return links;
}
