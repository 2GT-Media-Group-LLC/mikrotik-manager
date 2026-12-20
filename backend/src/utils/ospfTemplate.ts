/**
 * OSPF interface templates (#659), checked before anything is sent to a
 * router: which interfaces or networks run OSPF, in which area, and how.
 * RouterOS 7 names: /routing/ospf/interface-template (area, interfaces,
 * networks, type, cost, priority, passive, use-bfd, comment). Pure, so it is
 * tested without a device. Checked against RouterOS 7.25.
 */
import { isIP } from 'net';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
/** The network types RouterOS 7 offers, but virtual-link, which needs settings of its own. */
export const TEMPLATE_TYPES = ['broadcast', 'ptp', 'ptmp', 'ptp-unnumbered', 'nbma'] as const;
export type TemplateType = (typeof TEMPLATE_TYPES)[number];
/** RouterOS's own values, put back when the form leaves cost or priority empty: neither can be unset. */
export const DEFAULT_COST = 1;
export const DEFAULT_PRIORITY = 128;

export interface OspfTemplateInput {
  area: string;
  interfaces: string[];
  networks: string[];
  type: TemplateType;
  /** Null: RouterOS's default (1). */
  cost: number | null;
  /** Null: RouterOS's default (128). */
  priority: number | null;
  /** Sends no hellos: the networks are advertised, but no neighbor forms (a loopback, a LAN). */
  passive: boolean;
  useBfd: boolean;
  comment: string | null;
}

const text = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
const yes = (v: unknown) => v === true || v === 'true' || v === 'yes';
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map(text) : text(v).split(',')).map((s) => s.trim()).filter(Boolean);

/** An interface name as RouterOS shows it: anything but a comma, quote, backslash or control character. */
const ifaceName = (s: string) => s.length >= 1 && s.length <= 64 && !/[,"'\\]/.test(s) && [...s].every((ch) => ch.charCodeAt(0) >= 32);

function network(s: string): boolean {
  const m = /^(.+)\/(\d{1,3})$/.exec(s);
  if (!m) return false;
  const fam = isIP(m[1]);
  return fam === 4 ? Number(m[2]) <= 32 : fam === 6 ? Number(m[2]) <= 128 : false;
}

function bounded(raw: unknown, label: string, min: number, max: number): number | null | { error: string } {
  const s = text(raw);
  if (!s) return null;
  if (!/^\d{1,5}$/.test(s) || Number(s) < min || Number(s) > max) return { error: `${label} must be a whole number from ${min} to ${max}, or empty` };
  return Number(s);
}

export function parseOspfTemplate(body: Record<string, unknown>): OspfTemplateInput | { error: string } {
  const area = text(body.area);
  if (!NAME.test(area)) return { error: 'Choose the area' };
  const interfaces = [...new Set(list(body.interfaces))];
  const bad = interfaces.find((i) => !ifaceName(i));
  if (bad !== undefined) return { error: `${bad} is not an interface name` };
  const networks = [...new Set(list(body.networks))];
  const badNet = networks.find((n) => !network(n));
  if (badNet !== undefined) return { error: `${badNet} is not a network: use one like 10.1.0.0/24 or 2001:db8::/64` };
  // Neither: RouterOS would run OSPF on every interface, which no one means by an empty form.
  if (!interfaces.length && !networks.length) return { error: 'Choose at least one interface or network' };
  if (interfaces.length > 64 || networks.length > 64) return { error: 'At most 64 interfaces and 64 networks' };
  const type = (text(body.type) || 'broadcast') as TemplateType;
  if (!TEMPLATE_TYPES.includes(type)) return { error: `Network type must be one of ${TEMPLATE_TYPES.join(', ')}` };
  const cost = bounded(body.cost, 'Cost', 1, 65535);
  if (cost !== null && typeof cost === 'object') return cost;
  const priority = bounded(body.priority, 'Priority', 0, 255);
  if (priority !== null && typeof priority === 'object') return priority;
  const c = text(body.comment);
  if (c.length > 255 || /[\r\n]/.test(c)) return { error: 'Comment must be one line, at most 255 characters' };
  return {
    area, interfaces, networks, type, cost, priority,
    passive: yes(body.passive), useBfd: yes(body.use_bfd ?? body['use-bfd']), comment: c || null,
  };
}

/**
 * A template as RouterOS 7 takes it, for add or set. Editing writes every
 * field, so what the form left empty goes back to RouterOS's own value.
 */
export function templateParams(t: OspfTemplateInput, editing: boolean): Record<string, string> {
  const p: Record<string, string> = { area: t.area, type: t.type, 'use-bfd': t.useBfd ? 'yes' : 'no' };
  if (t.interfaces.length || editing) p.interfaces = t.interfaces.join(',');
  if (t.networks.length) p.networks = t.networks.join(',');
  if (t.cost !== null) p.cost = String(t.cost);
  else if (editing) p.cost = String(DEFAULT_COST);
  if (t.priority !== null) p.priority = String(t.priority);
  else if (editing) p.priority = String(DEFAULT_PRIORITY);
  // A flag: passive=no leaves it set on 7.25, so off is an unset (templateUnset).
  if (t.passive) p.passive = 'yes';
  if (t.comment !== null) p.comment = t.comment;
  else if (editing) p.comment = '';
  return p;
}

/** What to unset when editing: passive turned off, networks left empty. */
export function templateUnset(t: OspfTemplateInput): string[] {
  const out: string[] = [];
  if (!t.passive) out.push('passive');
  if (!t.networks.length) out.push('networks');
  return out;
}

/** "Change OSPF on ether2, 10.0.0.0/24 (area backbone)": what a template covers, for the change log. */
export function templateLabel(t: OspfTemplateInput): string {
  const what = [...t.interfaces, ...t.networks];
  return `${what.slice(0, 3).join(', ')}${what.length > 3 ? ` and ${what.length - 3} more` : ''} (area ${t.area})`;
}
