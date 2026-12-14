/**
 * The OSPF area and range forms' checks (#606), the same ones the server makes
 * (backend utils/ospfArea), so a mistake is shown before anything is sent.
 */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const DOTTED = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export interface AreaForm { name: string; area_id: string; instance: string; type: 'default' | 'stub' | 'nssa'; default_cost: string; no_summaries: boolean; comment: string }
export interface RangeForm { area: string; prefix: string; advertise: boolean; cost: string; comment: string }

const costProblem = (v: string, label: string) =>
  v.trim() && (!/^\d{1,8}$/.test(v.trim()) || Number(v) > 16777215) ? `${label} must be a whole number from 0 to 16777215, or empty.` : null;
const commentProblem = (v: string) => (v.length > 255 ? 'Comment must be at most 255 characters.' : null);

export function areaIdValid(v: string): boolean {
  const s = v.trim();
  return DOTTED.test(s) || (/^\d{1,10}$/.test(s) && Number(s) <= 4294967295);
}

export function areaFormProblem(f: AreaForm): string | null {
  if (!NAME.test(f.name.trim())) return 'Name: letters, digits, dot, dash or underscore.';
  if (!areaIdValid(f.area_id)) return 'Area ID must be dotted like 0.0.0.1, or a number.';
  if (f.instance.trim() && !NAME.test(f.instance.trim())) return 'Instance is not a valid name.';
  const backbone = f.area_id.trim() === '0.0.0.0' || f.area_id.trim() === '0';
  if (backbone && f.type !== 'default') return 'The backbone (0.0.0.0) can’t be a stub or NSSA area.';
  if (f.type !== 'default') { const c = costProblem(f.default_cost, 'Default cost'); if (c) return c; }
  return commentProblem(f.comment);
}

export function rangeFormProblem(f: RangeForm): string | null {
  if (!f.area) return 'Choose the area.';
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(f.prefix.trim());
  if (!m || !DOTTED.test(m[1]) || Number(m[2]) > 32) return 'Prefix must be an IPv4 network like 10.1.0.0/16.';
  const len = Number(m[2]);
  const addr = m[1].split('.').reduce((n, o) => n * 256 + Number(o), 0);
  const size = 2 ** (32 - len);
  if (addr % size !== 0) {
    const net = Math.floor(addr / size) * size;
    return `${m[1]}/${len} has host bits set: the network is ${[net >>> 24, (net >>> 16) & 255, (net >>> 8) & 255, net & 255].join('.')}/${len}.`;
  }
  return costProblem(f.cost, 'Cost') ?? commentProblem(f.comment);
}

const yes = (v: string | undefined) => v === 'true' || v === 'yes';
/** A RouterOS flag such as no-summaries: printed with an empty value when on, left out when off. */
export const flagOn = (v: string | undefined) => v !== undefined && v !== 'false' && v !== 'no';

/** A RouterOS area row as the form's starting point. */
export function areaFormOf(r: Record<string, string>): AreaForm {
  const t = r['type'];
  return {
    name: r['name'] ?? '', area_id: r['area-id'] ?? r['area'] ?? '', instance: r['instance'] ?? '',
    type: t === 'stub' || t === 'nssa' ? t : 'default', default_cost: r['default-cost'] ?? '',
    no_summaries: flagOn(r['no-summaries']), comment: r['comment'] ?? '',
  };
}

export function rangeFormOf(r: Record<string, string>): RangeForm {
  return {
    area: r['area'] ?? '', prefix: r['prefix'] ?? r['range'] ?? '', advertise: r['advertise'] === undefined ? true : yes(r['advertise']),
    cost: r['cost'] && /^\d+$/.test(r['cost']) ? r['cost'] : '', comment: r['comment'] ?? '',
  };
}
