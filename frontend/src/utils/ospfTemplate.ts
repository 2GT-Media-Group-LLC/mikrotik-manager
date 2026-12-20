/**
 * The OSPF interface template and instance forms' checks (#659), the same ones
 * the server makes (backend utils/ospfTemplate and bgpConnection), so a
 * mistake is shown before anything is sent.
 */
import { flagOn } from './ospfArea';

export const TEMPLATE_TYPES = [
  { value: 'broadcast', label: 'Broadcast' },
  { value: 'ptp', label: 'Point-to-point' },
  { value: 'ptmp', label: 'Point-to-multipoint' },
  { value: 'ptp-unnumbered', label: 'Point-to-point unnumbered' },
  { value: 'nbma', label: 'NBMA' },
] as const;
export const ORIGINATE_DEFAULT = [
  { value: 'never', label: 'Never' },
  { value: 'if-installed', label: 'If the router has one' },
  { value: 'always', label: 'Always' },
] as const;
export const REDISTRIBUTE = ['connected', 'static', 'ospf', 'isis', 'rip', 'bgp', 'bgp-mpls-vpn', 'dhcp', 'fantasy', 'modem', 'vpn'] as const;

export interface TemplateForm {
  area: string; interfaces: string[]; networks: string; type: string;
  cost: string; priority: string; passive: boolean; use_bfd: boolean; comment: string;
}
export interface InstanceForm {
  name: string; router_id: string; originate_default: string;
  in_filter_chain: string; out_filter_chain: string; redistribute: string[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const CHAIN = /^[A-Za-z0-9._-]{1,64}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9A-Fa-f:]{2,39}$/;

export const splitList = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

function networkValid(s: string): boolean {
  const m = /^(.+)\/(\d{1,3})$/.exec(s);
  if (!m) return false;
  if (IPV4.test(m[1])) return Number(m[2]) <= 32;
  return m[1].includes(':') && IPV6.test(m[1]) && Number(m[2]) <= 128;
}

const bounded = (v: string, label: string, min: number, max: number) =>
  v.trim() && (!/^\d{1,5}$/.test(v.trim()) || Number(v) < min || Number(v) > max) ? `${label} must be a whole number from ${min} to ${max}, or empty.` : null;

export function templateFormProblem(f: TemplateForm): string | null {
  if (!f.area) return 'Choose the area.';
  const nets = splitList(f.networks);
  if (!f.interfaces.length && !nets.length) return 'Choose at least one interface or network.';
  const bad = nets.find((n) => !networkValid(n));
  if (bad) return `${bad} is not a network: use one like 10.1.0.0/24 or 2001:db8::/64.`;
  return bounded(f.cost, 'Cost', 1, 65535) ?? bounded(f.priority, 'Priority', 0, 255)
    ?? (f.comment.length > 255 ? 'Comment must be at most 255 characters.' : null);
}

export function instanceFormProblem(f: InstanceForm): string | null {
  if (!NAME.test(f.name.trim())) return 'Name: letters, digits, dot, dash or underscore.';
  if (f.router_id.trim() && !IPV4.test(f.router_id.trim())) return 'Router ID must be an IPv4 address, such as the loopback’s.';
  for (const [v, label] of [[f.in_filter_chain, 'In filter'], [f.out_filter_chain, 'Out filter']] as const) {
    if (v.trim() && !CHAIN.test(v.trim())) return `${label} must be a routing filter chain name.`;
  }
  return null;
}

/** A RouterOS template row as the form's starting point. */
export function templateFormOf(r: Record<string, string>): TemplateForm {
  const yes = (v: string | undefined) => v === 'true' || v === 'yes';
  return {
    area: r['area'] ?? '', interfaces: splitList(r['interfaces'] ?? ''), networks: (r['networks'] ?? '').split(',').filter(Boolean).join(', '),
    type: r['type'] ?? 'broadcast',
    // RouterOS prints its defaults; they show as empty, so saving keeps them.
    cost: r['cost'] && r['cost'] !== '1' ? r['cost'] : '', priority: r['priority'] && r['priority'] !== '128' ? r['priority'] : '',
    passive: flagOn(r['passive']), use_bfd: yes(r['use-bfd']), comment: r['comment'] ?? '',
  };
}

/** A RouterOS instance row as the form's starting point. */
export function instanceFormOf(r: Record<string, string>): InstanceForm {
  const rid = r['router-id'] ?? '';
  return {
    name: r['name'] ?? '', router_id: IPV4.test(rid) ? rid : '', originate_default: r['originate-default'] || 'never',
    in_filter_chain: r['in-filter-chain'] ?? '', out_filter_chain: r['out-filter-chain'] ?? '',
    redistribute: splitList(r['redistribute'] ?? ''),
  };
}

/** The templates that name an interface. */
export function templatesFor(templates: Record<string, string>[], iface: string): Record<string, string>[] {
  return templates.filter((t) => splitList(t['interfaces'] ?? '').includes(iface));
}
