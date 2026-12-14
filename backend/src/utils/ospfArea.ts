/**
 * OSPF areas and area ranges (#606), checked before anything is sent to a
 * router. RouterOS 7 names: /routing/ospf/area (name, instance, area-id,
 * type, default-cost, no-summaries) and /routing/ospf/area/range (area,
 * prefix, advertise, cost). Pure, so it is tested without a device.
 */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const DOTTED = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export const AREA_TYPES = ['default', 'stub', 'nssa'] as const;
export type AreaType = (typeof AREA_TYPES)[number];

export interface OspfAreaInput {
  name: string;
  /** Dotted, as RouterOS shows it: 0.0.0.0 is the backbone. */
  areaId: string;
  instance: string | null;
  type: AreaType;
  /** The cost of the default route a stub or NSSA area is given; null leaves RouterOS's own. */
  defaultCost: number | null;
  /** A totally stubby area (stub or NSSA only): no summaries from other areas. */
  noSummaries: boolean;
  comment: string | null;
}

export interface OspfRangeInput {
  /** The area's name (RouterOS refers to areas by name). */
  area: string;
  prefix: string;
  /** Advertise the summary; false hides the networks it covers instead. */
  advertise: boolean;
  /** Null: RouterOS works it out from the networks it covers. */
  cost: number | null;
  comment: string | null;
}

const text = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
const yes = (v: unknown) => v === true || v === 'true' || v === 'yes';

/** "0", "1", "0.0.0.1": an area ID, dotted; a plain number is turned into its dotted form. */
export function areaIdOf(raw: unknown): string | null {
  const s = text(raw);
  if (DOTTED.test(s)) return s;
  if (/^\d{1,10}$/.test(s)) {
    const n = Number(s);
    if (n > 4294967295) return null;
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  return null;
}

function cost(raw: unknown, label: string, max: number): number | null | { error: string } {
  const s = text(raw);
  if (!s || s === 'default' || s === 'calculated') return null;
  if (!/^\d{1,10}$/.test(s) || Number(s) > max) return { error: `${label} must be a whole number from 0 to ${max}, or empty` };
  return Number(s);
}

function comment(raw: unknown): string | null | { error: string } {
  const s = text(raw);
  if (!s) return null;
  if (s.length > 255 || /[\r\n]/.test(s)) return { error: 'Comment must be one line, at most 255 characters' };
  return s;
}

export function parseOspfArea(body: Record<string, unknown>): OspfAreaInput | { error: string } {
  const name = text(body.name);
  if (!NAME.test(name)) return { error: 'Name is required: letters, digits, dot, dash or underscore' };
  const areaId = areaIdOf(body.area_id ?? body['area-id'] ?? body.area);
  if (!areaId) return { error: 'Area ID must be dotted like 0.0.0.1, or a number' };
  const instance = text(body.instance);
  if (instance && !NAME.test(instance)) return { error: 'Instance is not a valid name' };
  const type = (text(body.type) || 'default') as AreaType;
  if (!AREA_TYPES.includes(type)) return { error: `Type must be one of ${AREA_TYPES.join(', ')}` };
  if (areaId === '0.0.0.0' && type !== 'default') return { error: 'The backbone (0.0.0.0) can\'t be a stub or NSSA area' };
  const dc = cost(body.default_cost ?? body['default-cost'], 'Default cost', 16777215);
  if (dc !== null && typeof dc === 'object') return dc;
  const noSummaries = yes(body.no_summaries ?? body['no-summaries']);
  if (noSummaries && type === 'default') return { error: 'No summaries is only for a stub or NSSA area' };
  const c = comment(body.comment);
  if (c !== null && typeof c === 'object') return c;
  return { name, areaId, instance: instance || null, type, defaultCost: type === 'default' ? null : dc, noSummaries, comment: c };
}

export function parseOspfRange(body: Record<string, unknown>): OspfRangeInput | { error: string } {
  const area = text(body.area);
  if (!NAME.test(area)) return { error: 'Choose the area' };
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(text(body.prefix ?? body.range));
  if (!m || !DOTTED.test(m[1]) || Number(m[2]) > 32) return { error: 'Prefix must be an IPv4 network like 10.1.0.0/16' };
  const len = Number(m[2]);
  const addr = m[1].split('.').reduce((n, o) => n * 256 + Number(o), 0);
  // A host bit set means the prefix isn't the network RouterOS would summarise.
  if (addr % 2 ** (32 - len) !== 0) {
    const net = Math.floor(addr / 2 ** (32 - len)) * 2 ** (32 - len);
    return { error: `${m[1]}/${len} has host bits set: the network is ${[net >>> 24, (net >>> 16) & 255, (net >>> 8) & 255, net & 255].join('.')}/${len}` };
  }
  const adv = body.advertise === undefined || body.advertise === null || body.advertise === '' ? true : yes(body.advertise);
  const c = cost(body.cost, 'Cost', 16777215);
  if (c !== null && typeof c === 'object') return c;
  const cm = comment(body.comment);
  if (cm !== null && typeof cm === 'object') return cm;
  return { area, prefix: `${m[1]}/${len}`, advertise: adv, cost: c, comment: cm };
}

/** An area as RouterOS 7 takes it, for add or set. Editing clears what's left empty. */
export function areaParams(a: OspfAreaInput, editing: boolean): Record<string, string> {
  const p: Record<string, string> = { name: a.name, 'area-id': a.areaId, type: a.type };
  if (a.instance) p.instance = a.instance;
  // A flag: RouterOS 7 keeps it set after no-summaries=no, so off is an unset (areaUnset).
  if (a.noSummaries) p['no-summaries'] = 'yes';
  if (a.defaultCost !== null) p['default-cost'] = String(a.defaultCost);
  if (a.comment !== null) p.comment = a.comment;
  else if (editing) p.comment = '';
  return p;
}

/**
 * The properties to unset when editing, before the set: what the form left
 * empty or off. First, because RouterOS refuses type=default while
 * no-summaries is still on ("only valid for stubby areas"), checked on 7.25.
 */
export function areaUnset(a: OspfAreaInput): string[] {
  const out: string[] = [];
  if (a.defaultCost === null) out.push('default-cost');
  if (!a.noSummaries) out.push('no-summaries');
  return out;
}

/** A range as RouterOS 7 takes it, for add or set. */
export function rangeParams(r: OspfRangeInput, editing: boolean): Record<string, string> {
  const p: Record<string, string> = { area: r.area, prefix: r.prefix, advertise: r.advertise ? 'yes' : 'no' };
  if (r.cost !== null) p.cost = String(r.cost);
  if (r.comment !== null) p.comment = r.comment;
  else if (editing) p.comment = '';
  return p;
}
