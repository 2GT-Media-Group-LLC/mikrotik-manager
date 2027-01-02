// Sorting Firewall Logs' grouped view by a column (Discussion #85, Stanley):
// over every group, not the page's, so it's done in SQL.
import { firewallBaseChainSql } from './firewallEventSql';

/** The words in a rule's log prefix that say what it did, first match first. */
export const FIREWALL_ACTION_REGEX = {
  fasttrack: String.raw`\m(fasttrack|fast-track)\M`,
  drop: String.raw`\m(drop|deny|denied|block|blocked)\M`,
  reject: String.raw`\mreject(ed)?\M`,
  accept: String.raw`\m(accept|accepted|allow|allowed|permit|permitted)\M`,
} as const;

export const GROUP_SORTS = [
  'last', 'action', 'count', 'device', 'source', 'destination', 'protocol', 'application', 'rule', 'from', 'to', 'first',
] as const;
export type GroupSort = (typeof GROUP_SORTS)[number];
export interface GroupOrder { by: GroupSort; dir: 'asc' | 'desc' }

/** `?sort=` and `?dir=`, or null when either isn't one this knows. */
export function parseGroupOrder(sort: unknown, dir: unknown): GroupOrder | null {
  if (sort === undefined && dir === undefined) return { by: 'last', dir: 'desc' };
  if (!GROUP_SORTS.includes(sort as GroupSort) || (dir !== undefined && dir !== 'asc' && dir !== 'desc')) return null;
  return { by: sort as GroupSort, dir: dir ?? 'asc' };
}

const V4 = '^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])[.]){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$';
const G = '[0-9a-f]{1,4}';
const V6 = `^((${G}:){7}${G}|(${G}:){1,7}:|(${G}:){1,6}:${G}|(${G}:){1,5}(:${G}){1,2}|(${G}:){1,4}(:${G}){1,3}|(${G}:){1,3}(:${G}){1,4}|(${G}:){1,2}(:${G}){1,5}|${G}:(:${G}){1,6}|:((:${G}){1,7}|:))$`;

/** An address as one, so .9 sorts before .10 and IPv4 before IPv6. Anything that isn't an address is NULL rather than a failed cast. */
export const addressSql = (col: string): string =>
  `(CASE WHEN btrim(${col}, '[]') ~ '${V4}' OR btrim(${col}, '[]') ~* '${V6}' THEN btrim(${col}, '[]')::inet END)`;

/** Text the way people read it: no case, and ether2 before ether10. */
export const naturalSql = (expr: string): string =>
  `NULLIF(regexp_replace(regexp_replace(lower(${expr}), '([0-9]+)', '0000000000\\1', 'g'), '0*([0-9]{10})', '\\1', 'g'), '')`;

export interface SortContext {
  /** Adds a parameter and returns its placeholder. */
  p: (v: unknown) => string;
  /** Application names by "tcp/443". */
  services: () => Promise<Map<string, string>>;
  /** Interface to zone, on each zone-managed device. */
  zones: () => Promise<Map<number, Record<string, string>>>;
}

/**
 * The joins and ORDER BY for the groups `g` (and `d`, their devices). Empty
 * values come last whichever way it's sorted, and equal ones newest first.
 */
export async function groupOrderSql({ by, dir }: GroupOrder, ctx: SortContext): Promise<{ joins: string; order: string }> {
  const way = `${dir === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`;
  const ties = 'g.last_seen DESC, g.n DESC, g.sample';
  const on = (expr: string, joins = '') => ({ joins, order: `${expr} ${way}, ${ties}` });
  const zoneSide = async (side: 'in' | 'out', own: 'input' | 'output') => {
    const maps = await ctx.zones();
    const keys: string[] = [];
    const names: string[] = [];
    for (const [device, map] of maps) for (const [iface, zone] of Object.entries(map)) { keys.push(`${device}|${iface}`); names.push(zone); }
    return on(
      naturalSql(`CASE WHEN g.device_id = ANY(${ctx.p([...maps.keys()])}::int[]) AND ${firewallBaseChainSql('line')} = '${own}' THEN 'Router'
        WHEN z.zone <> '' THEN z.zone WHEN g.${side}_if !~ '^[(]' THEN g.${side}_if END`),
      `CROSS JOIN LATERAL (SELECT g.sample AS message) line
       LEFT JOIN unnest(${ctx.p(keys)}::text[], ${ctx.p(names)}::text[]) AS z(key, zone) ON z.key = g.device_id::text || '|' || g.${side}_if`);
  };
  switch (by) {
    case 'last': return { joins: '', order: `g.last_seen ${way}, g.n DESC, g.sample` };
    case 'first': return on('g.first_seen');
    case 'count': return on('g.n');
    case 'device': return on(naturalSql('d.name'));
    case 'source': return on(addressSql('g.src'));
    case 'destination': return { joins: '', order: `${addressSql('g.dst')} ${way}, g.dst_port::numeric ${way}, ${ties}` };
    case 'protocol': return on('g.proto');
    case 'action': {
      const r = FIREWALL_ACTION_REGEX;
      return on(`(CASE WHEN g.prefix ~* '${r.fasttrack}' THEN 'fasttrack' WHEN g.prefix ~* '${r.drop}' THEN 'drop'
        WHEN g.prefix ~* '${r.reject}' THEN 'reject' WHEN g.prefix ~* '${r.accept}' THEN 'accept' ELSE 'unknown' END)`);
    }
    case 'application': {
      const services = await ctx.services();
      return on('lower(a.name)', `LEFT JOIN unnest(${ctx.p([...services.keys()])}::text[], ${ctx.p([...services.values()])}::text[]) AS a(key, name)
        ON a.key = lower(g.proto) || '/' || g.dst_port`);
    }
    // As the cell reads: the chain, then the rule's tag. Zones stand in for the chain on a tagged rule's line.
    case 'rule': {
      const tag = `lower(substring(g.prefix from '(?:^|[[:space:]])mtm#([0-9A-Za-z]{4})(?=[[:space:]]|$)'))`;
      const zoned = ctx.p([...(await ctx.zones()).keys()]);
      return on(naturalSql(`concat_ws(' ', CASE WHEN g.device_id = ANY(${zoned}::int[]) AND ${tag} IS NOT NULL THEN NULL ELSE g.chain END, 'rule mtm#' || ${tag})`));
    }
    case 'from': return zoneSide('in', 'output');
    case 'to': return zoneSide('out', 'input');
  }
}
