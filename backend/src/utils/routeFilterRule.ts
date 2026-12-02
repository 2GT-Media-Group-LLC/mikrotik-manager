/**
 * RouterOS 7 routing filter rules from fields, and back (#544, from Ron).
 * RouterOS 7 replaced v6's form with a script per rule:
 *
 *   if (dst in 10.0.0.0/8 && dst-len in 8-24 && protocol bgp) { set bgp-local-pref 200; accept; }
 *
 * This builds such a rule from the fields a v6 user knows, and reads one
 * back into fields when it's of that shape, so it can be edited the same way;
 * anything else is edited as text. Every value is checked against the
 * characters its kind allows, so a field can't close the condition or add
 * commands. Kept the same as frontend/src/utils/routeFilterRule.ts.
 */

export const FILTER_PROTOCOLS = ['bgp', 'connected', 'dhcp', 'modem', 'ospf', 'rip', 'slaac', 'static', 'vpn'] as const;
export const FILTER_AFIS = ['ipv4', 'ipv6', 'l2vpn', 'l2vpn-cisco', 'vpnv4', 'vpnv6'] as const;
export const OSPF_TYPES = ['intra', 'inter', 'ext1', 'ext2', 'nssa1', 'nssa2'] as const;
export const FILTER_ACTIONS = ['accept', 'reject', 'return', 'jump'] as const;
export type FilterAction = typeof FILTER_ACTIONS[number];

export interface FilterFields {
  /** Destination: a prefix (`in` it, or exactly it with dstExact) or an address list's name. */
  dst?: string;
  dstExact?: boolean;
  /** Prefix length, "24" or "16-24". */
  dstLen?: string;
  protocol?: string;
  afi?: string;
  /** BGP AS path regular expression, RouterOS 7 style: "^65001", "^(65001|65002)", "65001$". */
  asPath?: string;
  /** The BGP peer's AS (bgp-input-remote-as). */
  remoteAs?: string;
  ospfType?: string;
  /** The routing table the route came from (rtab). */
  table?: string;
  action: FilterAction;
  /** jump: the chain to jump to. */
  jumpChain?: string;
  setDistance?: string;
  setLocalPref?: string;
  setMed?: string;
  /** How many times to prepend the router's AS. */
  setPrepend?: string;
  /** Communities to add, e.g. "65000:100,no-export". */
  addCommunities?: string;
  setPrefSrc?: string;
  setBlackhole?: boolean;
}

const PREFIX = /^(\d{1,3}(\.\d{1,3}){3}\/\d{1,2}|[0-9a-f:]+\/\d{1,3})$/i;
const LIST_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,62}$/;
const NUM = /^\d{1,10}$/;
const SIGNED = /^[+-]?\d{1,10}$/;
const LEN = /^\d{1,3}(-\d{1,3})?$/;
const CHAIN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
// AS path regex, RouterOS 7 style (one AS number per item, not a string): AS numbers, ranges,
// spaces, regex operators and [[:num-list:]] names; no quotes, braces, semicolons or backslashes.
const AS_PATH = /^[0-9A-Za-z_:^$.*+?()[\]| -]{1,120}$/;
const COMMUNITY = /^((\d{1,10}:\d{1,10})|no-export|no-advertise|no-export-subconfed|graceful-shutdown|blackhole|local-as|llgr-stale|no-llgr|accept-own)$/;
const ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]+)$/i;

/** The first problem with the fields, or null. */
export function filterFieldsProblem(f: FilterFields): string | null {
  if (!FILTER_ACTIONS.includes(f.action)) return 'Choose what the rule does.';
  if (f.dst && !PREFIX.test(f.dst) && !LIST_NAME.test(f.dst)) return `${f.dst} isn't a prefix like 10.0.0.0/8, or an address list's name.`;
  if (f.dstLen) {
    if (!LEN.test(f.dstLen)) return 'Prefix length is a number, or a range like 16-24.';
    const [a, b] = f.dstLen.split('-').map(Number);
    if (a > 128 || (b !== undefined && (b > 128 || b < a))) return 'Prefix length is 0 to 128, the smaller first.';
  }
  if (f.protocol && !(FILTER_PROTOCOLS as readonly string[]).includes(f.protocol)) return 'Choose a protocol from the list.';
  if (f.afi && !(FILTER_AFIS as readonly string[]).includes(f.afi)) return 'Choose an address family from the list.';
  if (f.ospfType && !(OSPF_TYPES as readonly string[]).includes(f.ospfType)) return 'Choose an OSPF route type from the list.';
  if (f.asPath && !AS_PATH.test(f.asPath)) return 'The AS path is a regular expression of AS numbers, like ^65001 or ^(65001|65002) (no quotes, braces, semicolons or backslashes).';
  if (f.remoteAs && !NUM.test(f.remoteAs)) return 'The peer AS is a number.';
  if (f.table && !LIST_NAME.test(f.table)) return 'The routing table is a name, like main.';
  if (f.action === 'jump' && !(f.jumpChain && CHAIN.test(f.jumpChain))) return 'Name the chain to jump to.';
  if (f.setDistance && !SIGNED.test(f.setDistance)) return 'Distance is a number, or +n / -n to change it.';
  if (f.setLocalPref && !SIGNED.test(f.setLocalPref)) return 'Local preference is a number, or +n / -n.';
  if (f.setMed && !SIGNED.test(f.setMed)) return 'MED is a number, or +n / -n.';
  if (f.setPrepend && !(NUM.test(f.setPrepend) && Number(f.setPrepend) >= 1 && Number(f.setPrepend) <= 16)) return 'Prepend the AS 1 to 16 times.';
  if (f.addCommunities && !f.addCommunities.split(',').map((s) => s.trim()).every((c) => COMMUNITY.test(c))) return 'Communities look like 65000:100, or a well-known name such as no-export, separated by commas.';
  if (f.setPrefSrc && !ADDRESS.test(f.setPrefSrc)) return 'Preferred source is an address.';
  return null;
}

/** The rule's text, from fields that passed filterFieldsProblem. */
export function buildFilterRule(f: FilterFields): string {
  const m: string[] = [];
  if (f.dst) m.push(`dst ${f.dstExact && PREFIX.test(f.dst) ? '==' : 'in'} ${f.dst}`);
  if (f.dstLen) m.push(f.dstLen.includes('-') ? `dst-len in ${f.dstLen}` : `dst-len == ${f.dstLen}`);
  if (f.protocol) m.push(`protocol ${f.protocol}`);
  if (f.afi) m.push(`afi ${f.afi}`);
  // Quoted: unquoted, a space or a parenthesis breaks the rule (tested on 7.25.2).
  if (f.asPath) m.push(`bgp-as-path "${f.asPath}"`);
  if (f.remoteAs) m.push(`bgp-input-remote-as == ${f.remoteAs}`);
  if (f.ospfType) m.push(`ospf-type ${f.ospfType}`);
  if (f.table) m.push(`rtab ${f.table}`);
  const a: string[] = [];
  if (f.setDistance) a.push(`set distance ${f.setDistance}`);
  if (f.setLocalPref) a.push(`set bgp-local-pref ${f.setLocalPref}`);
  if (f.setMed) a.push(`set bgp-out-med ${f.setMed}`);
  if (f.setPrepend) a.push(`set bgp-path-prepend ${f.setPrepend}`);
  if (f.addCommunities) a.push(`append bgp-communities ${f.addCommunities.split(',').map((s) => s.trim()).join(',')}`);
  if (f.setPrefSrc) a.push(`set pref-src ${f.setPrefSrc}`);
  if (f.setBlackhole) a.push('set blackhole yes');
  a.push(f.action === 'jump' ? `jump ${f.jumpChain}` : f.action);
  const body = `${a.join('; ')};`;
  return m.length ? `if (${m.join(' && ')}) { ${body} }` : body;
}

/**
 * Fields from a rule's text, when it is of the shape buildFilterRule writes
 * (any spacing); null for anything else (else branches, ||, not, other
 * properties), which is then edited as text.
 */
export function parseFilterRule(text: string): FilterFields | null {
  const t = text.trim().replace(/\s+/g, ' ');
  let cond = '';
  let body = t;
  const m = /^if ?\((.*)\) ?\{(.*)\}$/.exec(t);
  if (m) { cond = m[1].trim(); body = m[2].trim(); } else if (/[{}()]/.test(t)) return null;
  if (/\|\||\bnot\b|\belse\b/.test(cond)) return null;
  const f: FilterFields = { action: 'accept' };
  for (const part of cond ? cond.split('&&').map((s) => s.trim()) : []) {
    let x: RegExpExecArray | null;
    if ((x = /^dst (in|==) (\S+)$/.exec(part))) { f.dst = x[2]; if (x[1] === '==') f.dstExact = true; }
    else if ((x = /^dst-len (?:in|==) (\d{1,3}(?:-\d{1,3})?)$/.exec(part))) f.dstLen = x[1];
    else if ((x = /^protocol (\S+)$/.exec(part))) f.protocol = x[1];
    else if ((x = /^afi (\S+)$/.exec(part))) f.afi = x[1];
    else if ((x = /^bgp-as-path "([^"]+)"$/.exec(part)) || (x = /^bgp-as-path (\S+)$/.exec(part))) f.asPath = x[1];
    else if ((x = /^bgp-input-remote-as == (\d+)$/.exec(part))) f.remoteAs = x[1];
    else if ((x = /^ospf-type (\S+)$/.exec(part))) f.ospfType = x[1];
    else if ((x = /^rtab (\S+)$/.exec(part))) f.table = x[1];
    else return null;
  }
  const actions = body.split(';').map((s) => s.trim()).filter(Boolean);
  let terminal = false;
  for (const a of actions) {
    let x: RegExpExecArray | null;
    if (terminal) return null;
    if ((x = /^set distance (\S+)$/.exec(a))) f.setDistance = x[1];
    else if ((x = /^set bgp-local-pref (\S+)$/.exec(a))) f.setLocalPref = x[1];
    else if ((x = /^set bgp-out-med (\S+)$/.exec(a))) f.setMed = x[1];
    else if ((x = /^set bgp-path-prepend (\d+)$/.exec(a))) f.setPrepend = x[1];
    else if ((x = /^append bgp-communities (\S+)$/.exec(a))) f.addCommunities = x[1];
    else if ((x = /^set pref-src (\S+)$/.exec(a))) f.setPrefSrc = x[1];
    else if (/^set blackhole (yes|true)$/.test(a)) f.setBlackhole = true;
    else if ((x = /^jump (\S+)$/.exec(a))) { f.action = 'jump'; f.jumpChain = x[1]; terminal = true; }
    else if (a === 'accept' || a === 'reject' || a === 'return') { f.action = a; terminal = true; }
    else return null;
  }
  if (!terminal) return null;
  return filterFieldsProblem(f) ? null : f;
}

/** A rule in words, for the list: "dst in 10.0.0.0/8, protocol bgp → set local-pref 200, accept". */
export function describeFilterRule(text: string): string | null {
  const f = parseFilterRule(text);
  if (!f) return null;
  const m: string[] = [];
  if (f.dst) m.push(`${f.dstExact ? 'exactly ' : ''}${f.dst}`);
  if (f.dstLen) m.push(`length ${f.dstLen}`);
  if (f.protocol) m.push(f.protocol);
  if (f.afi) m.push(f.afi);
  if (f.asPath) m.push(`AS path ${f.asPath}`);
  if (f.remoteAs) m.push(`from AS ${f.remoteAs}`);
  if (f.ospfType) m.push(`OSPF ${f.ospfType}`);
  if (f.table) m.push(`table ${f.table}`);
  const a: string[] = [];
  if (f.setDistance) a.push(`distance ${f.setDistance}`);
  if (f.setLocalPref) a.push(`local-pref ${f.setLocalPref}`);
  if (f.setMed) a.push(`MED ${f.setMed}`);
  if (f.setPrepend) a.push(`prepend ×${f.setPrepend}`);
  if (f.addCommunities) a.push(`+communities ${f.addCommunities}`);
  if (f.setPrefSrc) a.push(`pref-src ${f.setPrefSrc}`);
  if (f.setBlackhole) a.push('blackhole');
  const verb = f.action === 'jump' ? `jump to ${f.jumpChain}` : f.action;
  return `${m.length ? m.join(', ') : 'every route'} → ${[...a.map((x) => `set ${x}`), verb].join(', ')}`;
}
