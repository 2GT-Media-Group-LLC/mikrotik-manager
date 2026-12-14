/**
 * SNMP devices (#607) among the Devices page's collections: which collection
 * each role belongs to, what a row says, and the filters the page applies.
 */
import type { GatewayView, SnmpRole } from '../services/api';

export const SNMP_ROLES: { role: SnmpRole; label: string; hint: string }[] = [
  { role: 'gateway', label: 'Gateway', hint: 'A router or firewall that is the site’s way out: the internet above it on the map, its WAN and ISP, and client IPs from its ARP table.' },
  { role: 'switch', label: 'Switch', hint: 'Monitored; a layer 3 switch’s ARP table also fills in client IPs.' },
  { role: 'ap', label: 'Access point', hint: 'Monitored, named and iconed on the map.' },
  { role: 'other', label: 'Other', hint: 'A UPS, server, printer or anything else: monitored.' },
];
export const roleLabel = (r: SnmpRole | undefined) => SNMP_ROLES.find((x) => x.role === (r ?? 'gateway'))!.label;

/** The Devices page's ?type= for each role; 'other' is under All Devices only. */
export const ROLE_TYPE: Record<SnmpRole, string | null> = { gateway: 'GW', switch: 'SW', ap: 'AP', other: null };

/** The topology node kind whose icon stands for a role (nodes.tsx NODE_KINDS). */
export const ROLE_KIND: Record<SnmpRole, string> = { gateway: 'router', switch: 'switch', ap: 'ap', other: 'other' };

export type SnmpStatus = 'online' | 'offline' | 'paused' | 'unknown';

/** Answering, not answering, not read (turned off) or not read yet. */
export function snmpStatus(g: Pick<GatewayView, 'enabled' | 'last_error' | 'last_run_at'>): SnmpStatus {
  if (!g.enabled) return 'paused';
  if (g.last_error) return 'offline';
  return g.last_run_at ? 'online' : 'unknown';
}

/** Make and model, as the row shows it. */
export function makeModel(g: GatewayView): string {
  const i = g.status?.identity;
  return [i?.vendor, i?.product ?? i?.model].filter(Boolean).join(' ');
}

export const displayName = (g: GatewayView) => g.name || g.status?.system.name || g.address;

export interface SnmpFilter {
  /** The page's ?type= (AP, SW, RTR, WISP, GW) or null for All Devices. */
  type: string | null;
  search: string;
  status: 'all' | 'online' | 'offline' | 'updates';
  /** A filter only MikroTik devices have (tag, rack, location, API, login) is set. */
  mikrotikOnly: boolean;
}

/** The SNMP devices a Devices view shows, by name. */
export function filterSnmp(list: GatewayView[], f: SnmpFilter): GatewayView[] {
  if (f.mikrotikOnly || f.status === 'updates') return [];
  const q = f.search.trim().toLowerCase();
  return list.filter((g) => {
    if (f.type && ROLE_TYPE[g.role ?? 'gateway'] !== f.type) return false;
    const st = snmpStatus(g);
    if (f.status === 'online' && st !== 'online') return false;
    if (f.status === 'offline' && st !== 'offline') return false;
    if (q && ![displayName(g), g.address, makeModel(g), g.status?.system.description, ...g.sites.map((s) => s.name)]
      .some((v) => v && v.toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => displayName(a).localeCompare(displayName(b)));
}

/** Roles whose ARP table fills in client IPs: a gateway, and a (layer 3) switch. */
export const readsArp = (role: SnmpRole | undefined) => (role ?? 'gateway') === 'gateway' || role === 'switch';
