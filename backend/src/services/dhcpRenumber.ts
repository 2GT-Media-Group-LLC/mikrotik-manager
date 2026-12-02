/**
 * A bridge's DHCP server moved to the bridge's new subnet (#466). When an
 * address edit moves an interface from one IPv4 subnet to another, the DHCP
 * server on that interface still hands out the old one: its network (address,
 * gateway, DNS and NTP servers) and its pool. The plan says what would
 * change; nothing changes until it's applied, and a plan with something that
 * doesn't fit in the new subnet isn't applied at all.
 */
import type { DeviceCollector } from './mikrotik/DeviceCollector';
import { cidrText, contains, ipToInt, moveAddress, moveAddressList, moveNetwork, moveRanges, parseCidr } from '../utils/ipv4Renumber';

export interface RenumberChange {
  menu: 'network' | 'pool';
  id: string;
  /** The pool's name, or the network's address before the move. */
  name: string;
  field: string;
  from: string;
  to: string;
}

export interface RenumberPlan {
  interface: string;
  from: string;
  to: string;
  servers: string[];
  changes: RenumberChange[];
  /** What can't be moved; with any, the plan isn't applied. */
  problems: string[];
  /** Static leases still in the old subnet, left for the DHCP page. */
  staticLeases: number;
}

export async function renumberPlan(collector: DeviceCollector, iface: string, fromAddr: string, toAddr: string): Promise<RenumberPlan> {
  const from = parseCidr(fromAddr);
  const to = parseCidr(toAddr);
  const plan: RenumberPlan = {
    interface: iface, from: from ? cidrText(from) : fromAddr, to: to ? cidrText(to) : toAddr,
    servers: [], changes: [], problems: [], staticLeases: 0,
  };
  if (!from || !to || (from.base === to.base && from.prefix === to.prefix)) return plan;

  const servers = (await collector.getDhcpServers('ipv4')).filter((s) => s.interface === iface);
  if (servers.length === 0) return plan;
  plan.servers = servers.map((s) => s.name);
  const poolNames = new Set(servers.map((s) => s['address-pool']).filter((p) => p && p !== 'static-only'));

  const [networks, pools, leases] = await Promise.all([
    collector.getDhcpNetworks(),
    collector.getDhcpPools('ipv4'),
    collector.getDhcpLeases('ipv4'),
  ]);

  for (const n of networks) {
    const net = parseCidr(n.address ?? '');
    if (!net || n.dynamic === 'true' || !contains(from, net.base) || net.prefix < from.prefix) continue;
    const change = (field: string, value: string | null, was: string) => {
      if (value === null) plan.problems.push(`The ${field} ${was} of DHCP network ${n.address} doesn't fit in ${cidrText(to)}.`);
      else if (value !== was) plan.changes.push({ menu: 'network', id: n['.id'], name: n.address, field, from: was, to: value });
    };
    change('address', moveNetwork(n.address, from, to), n.address);
    if (n.gateway) change('gateway', moveAddressList(n.gateway, from, to), n.gateway);
    if (n['dns-server']) change('dns-server', moveAddressList(n['dns-server'], from, to), n['dns-server']);
    if (n['ntp-server']) change('ntp-server', moveAddressList(n['ntp-server'], from, to), n['ntp-server']);
    if (n.netmask && n.netmask === String(from.prefix) && to.prefix !== from.prefix) change('netmask', String(to.prefix), n.netmask);
  }

  for (const p of pools) {
    if (!poolNames.has(p.name) || !p.ranges) continue;
    const moved = moveRanges(p.ranges, from, to);
    if (moved === null) {
      // A pool for another subnet as well isn't this move's to make.
      if (p.ranges.split(/[,-]/).some((a) => { const n = ipToInt(a); return n !== null && contains(from, n); })) {
        plan.problems.push(`Pool ${p.name} (${p.ranges}) doesn't fit in ${cidrText(to)}.`);
      }
      continue;
    }
    if (moved !== p.ranges) plan.changes.push({ menu: 'pool', id: p['.id'], name: p.name, field: 'ranges', from: p.ranges, to: moved });
  }

  const names = new Set(plan.servers);
  plan.staticLeases = leases.filter((l) => l.dynamic !== 'true'
    && (names.has(l.server) || l.server === 'all' || !l.server)
    && moveAddress(l.address ?? '', from, from) !== null).length;
  return plan;
}

/** Make the plan's changes: each network and pool set once, with all its fields. */
export async function applyRenumber(collector: DeviceCollector, plan: RenumberPlan): Promise<void> {
  const grouped = new Map<string, { menu: RenumberChange['menu']; id: string; params: Record<string, string> }>();
  for (const c of plan.changes) {
    const key = `${c.menu}:${c.id}`;
    const g = grouped.get(key) ?? { menu: c.menu, id: c.id, params: {} };
    g.params[c.field] = c.to;
    grouped.set(key, g);
  }
  for (const g of grouped.values()) {
    if (g.menu === 'network') await collector.updateDhcpNetwork(g.id, g.params);
    else await collector.updateDhcpPool(g.id, g.params);
  }
}
