// Pure helpers for the firewall UI: byte formatting and plain-English rule
// summaries ("Allow TCP from LAN to any on 443"). Kept separate so they're
// unit-testable without rendering.

export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(2)}B`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes < 1024 ** 4) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
}

const ACTION_VERB: Record<string, string> = {
  accept: 'Allow', drop: 'Drop', reject: 'Reject', tarpit: 'Tarpit',
  log: 'Log', jump: 'Jump to', return: 'Return', passthrough: 'Pass through',
  masquerade: 'Masquerade', 'src-nat': 'Source-NAT', 'dst-nat': 'Forward',
  netmap: '1:1 NAT', redirect: 'Redirect',
};

type Ruleish = Record<string, string | undefined>;

/** RouterOS negates a matcher with a leading "!" (#701). */
export function splitNot(v: string | undefined): { not: boolean; value: string } {
  const s = v ?? '';
  return s.startsWith('!') ? { not: true, value: s.slice(1) } : { not: false, value: s };
}
const shown = (v: string, prefix = '') => {
  const { not, value } = splitNot(v);
  return `${not ? 'not ' : ''}${prefix}${value}`;
};

function endpoint(addr?: string, list?: string, iface?: string, ifaceList?: string): string {
  if (list) return shown(list, 'list:');
  if (addr) return shown(addr);
  if (iface) return `if:${iface}`;
  if (ifaceList) return `if-list:${ifaceList}`;
  return 'any';
}

/** An interface, or an interface list (#600), for a NAT summary's "out"/"in". */
const ifaceOf = (r: Ruleish, dir: 'in' | 'out'): string | undefined =>
  r[`${dir}-interface`] || (r[`${dir}-interface-list`] ? `list ${r[`${dir}-interface-list`]}` : undefined);

// Build a readable one-liner for a firewall filter rule. Accepts RouterOS
// dashed keys (e.g. 'src-address') as returned by the API.
export function ruleSummary(r: Ruleish): string {
  const action = (r.action ?? '').toLowerCase();
  const verb = ACTION_VERB[action] ?? action ?? 'rule';
  const proto = r.protocol ? r.protocol.toUpperCase() : 'any';
  const src = endpoint(r['src-address'], r['src-address-list'], r['in-interface'], r['in-interface-list']);
  const dst = endpoint(r['dst-address'], r['dst-address-list'], r['out-interface'], r['out-interface-list']);
  const port = r['dst-port'] ? ` on ${r['dst-port']}` : '';
  const state = r['connection-state'] ? ` [${r['connection-state']}]` : '';
  const tgt = action === 'jump' && r['jump-target'] ? ` ${r['jump-target']}` : '';
  return `${verb}${tgt} ${proto} from ${src} to ${dst}${port}${state}`;
}

// Readable one-liner for a NAT rule.
export function natSummary(r: Ruleish): string {
  const action = (r.action ?? '').toLowerCase();
  if (action === 'masquerade') {
    return `Masquerade ${endpoint(r['src-address'])} out ${ifaceOf(r, 'out') || 'any'}`;
  }
  if (action === 'dst-nat') {
    const proto = r.protocol ? r.protocol.toUpperCase() : '';
    const ext = r['dst-port'] ? `:${r['dst-port']}` : '';
    const to = [r['to-addresses'], r['to-ports'] && `:${r['to-ports']}`].filter(Boolean).join('');
    return `Forward ${proto} ${endpoint(r['dst-address'], undefined, r['in-interface'], r['in-interface-list'])}${ext} → ${to || 'target'}`;
  }
  // The WAN a source translation leaves by, or a destination one arrives on (#440).
  const out = ifaceOf(r, 'out') ? ` out ${ifaceOf(r, 'out')}` : '';
  const via = ifaceOf(r, 'in') ? ` in ${ifaceOf(r, 'in')}` : '';
  if (action === 'src-nat') {
    return `Source-NAT ${endpoint(r['src-address'])} → ${r['to-addresses'] || 'target'}${out}`;
  }
  if (action === 'netmap') {
    if ((r.chain ?? '').toLowerCase() === 'srcnat') {
      return `Netmap ${endpoint(r['src-address'])} → ${r['to-addresses'] || 'target'}${out}`;
    }
    return `1:1 NAT ${endpoint(r['dst-address'])} ↔ ${r['to-addresses'] || 'target'}${via}`;
  }
  if (action === 'redirect') {
    return `Redirect ${r.protocol?.toUpperCase() || ''} ${r['dst-port'] || ''} → router:${r['to-ports'] || ''}`;
  }
  return `${ACTION_VERB[action] ?? action} (${r.chain})`;
}

/**
 * Settings a filter rule has that the rule editor doesn't show (#701), as
 * "name=value": an edit keeps them (it only sets the editor's fields), a copy
 * made with Duplicate doesn't have them. Counters and read-only state aren't
 * settings and are left out.
 */
const EDITOR_FIELDS = new Set([
  'chain', 'action', 'protocol', 'comment', 'disabled', 'src-address', 'dst-address', 'src-port', 'dst-port',
  'in-interface', 'out-interface', 'in-interface-list', 'out-interface-list', 'connection-state', 'jump-target',
  'log', 'log-prefix', 'src-address-list', 'dst-address-list',
]);
const READ_ONLY = new Set(['.id', '.nextid', '.about', 'bytes', 'packets', 'dynamic', 'invalid']);
export function ruleExtras(r: Ruleish): string[] {
  return Object.entries(r)
    .filter(([k, v]) => !EDITOR_FIELDS.has(k) && !READ_ONLY.has(k) && v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${v}`);
}
