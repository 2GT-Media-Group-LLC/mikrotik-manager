/**
 * Restoring part of a configuration export, and restoring past what already
 * exists (#560, #561).
 *
 * A restore replays an export onto the running configuration, and RouterOS's
 * /import stops at the first line that fails: "already have interface list
 * with such name", or a /disk partition the hardware won't take. Two ways
 * round it:
 *
 *   - sections: restore only some of the export (the same split as the Export
 *     tab, frontend/src/utils/rscSections.ts; keep the two in step);
 *   - skip what exists: every command runs on its own, so one that fails is
 *     skipped and reported, and the rest still runs. What's missing is added;
 *     what exists keeps its current settings.
 */

export type RscSectionKey =
  | 'interfaces' | 'hardware' | 'wireless' | 'addresses' | 'dhcp-server' | 'dhcp-leases' | 'routing'
  | 'address-lists' | 'firewall' | 'users' | 'scripts' | 'other';

export const RSC_SECTION_KEYS: RscSectionKey[] = [
  'interfaces', 'hardware', 'wireless', 'addresses', 'dhcp-server', 'dhcp-leases', 'routing',
  'address-lists', 'firewall', 'users', 'scripts', 'other',
];

const PREFIXES: [string, RscSectionKey][] = [
  ['interface', 'interfaces'],
  ['interface wireless', 'wireless'],
  ['interface wifi', 'wireless'],
  ['interface wifiwave2', 'wireless'],
  ['caps-man', 'wireless'],
  // Tied to the hardware it was taken from: disks and partitions, RouterBOOT.
  ['disk', 'hardware'],
  ['system routerboard', 'hardware'],
  ['ip address', 'addresses'],
  ['ipv6 address', 'addresses'],
  ['ip dhcp-server', 'dhcp-server'],
  ['ip pool', 'dhcp-server'],
  ['ipv6 dhcp-server', 'dhcp-server'],
  ['ipv6 pool', 'dhcp-server'],
  ['ip dhcp-server lease', 'dhcp-leases'],
  ['ipv6 dhcp-server binding', 'dhcp-leases'],
  ['routing', 'routing'],
  ['ip route', 'routing'],
  ['ipv6 route', 'routing'],
  ['ip vrf', 'routing'],
  ['ip firewall', 'firewall'],
  ['ipv6 firewall', 'firewall'],
  ['ip firewall address-list', 'address-lists'],
  ['ipv6 firewall address-list', 'address-lists'],
  ['user', 'users'],
  ['radius', 'users'],
  ['system script', 'scripts'],
  ['system scheduler', 'scripts'],
];

export function sectionOf(path: string): RscSectionKey {
  const words = path.replace(/^\//, '').trim().split(/\s+/);
  let best: { len: number; key: RscSectionKey } = { len: 0, key: 'other' };
  for (const [prefix, key] of PREFIXES) {
    const len = prefix.split(' ').length;
    if (len > best.len && words.slice(0, len).join(' ') === prefix) best = { len, key };
  }
  return best.key;
}

const BLOCK_START = /^\/[a-z0-9]/i;

/** Only the chosen sections, in the export's order, under its header lines. */
export function filterSections(text: string, sections: RscSectionKey[]): string {
  const wanted = new Set(sections);
  const out: string[] = [];
  let keep = true;
  let started = false;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (BLOCK_START.test(line)) { started = true; keep = wanted.has(sectionOf(line.trim())); }
    if (!started || keep) out.push(line);
  }
  return out.join('\n');
}

/** The sections an export has, so a request can be checked against them. */
export function sectionsIn(text: string): Set<RscSectionKey> {
  const found = new Set<RscSectionKey>();
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) if (BLOCK_START.test(line)) found.add(sectionOf(line.trim()));
  return found;
}

export interface SkippedLine {
  /** Line of the restored script the command starts on. */
  line: number;
  /** The command, shortened. */
  command: string;
  /** RouterOS's reason, on 7.13 and later. */
  error: string | null;
}

/** RouterOS 7.13 added `:onerror`, which hands over the error message. */
export function supportsOnError(version: string | null | undefined): boolean {
  const m = /^(\d+)\.(\d+)/.exec((version ?? '').trim());
  if (!m) return false;
  const [maj, min] = [Number(m[1]), Number(m[2])];
  return maj > 7 || (maj === 7 && min >= 13);
}

const SKIP_TAG = 'mtm-skip';
/** What a skipped add reports when an identical entry is already there. */
export const ALREADY = 'already there with the same settings';

/** A command spanning lines, as one line: the continuations joined. */
function oneLine(block: string[]): string {
  return block.map((l, k) => {
    const s = k ? l.trimStart() : l.trim();
    return k < block.length - 1 ? s.replace(/\\\s*$/, '') : s.trimEnd();
  }).join('');
}

/**
 * Wrap every command so a failure skips it and says so, instead of stopping
 * the import. A command spanning lines (a trailing backslash) is wrapped
 * whole. Menu paths, comments and blank lines are left as they are.
 */
export function wrapForSkip(text: string, onError: boolean): { script: string; commands: Map<number, string> } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const commands = new Map<number, string>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (t === '' || t.startsWith('#') || BLOCK_START.test(line)) { out.push(line); i++; continue; }
    const start = i;
    while (i < lines.length - 1 && /\\\s*$/.test(lines[i])) i++;
    const block = lines.slice(start, i + 1);
    const n = start + 1;
    const flat = block.map((l) => l.trim().replace(/\\$/, '').trim()).join(' ');
    commands.set(n, flat.slice(0, 160));
    // An add first looks for an entry with the same properties: menus with no
    // unique name (firewall rules, routes, policies) take a second copy
    // without complaint. When RouterOS can't search on a property, the add
    // runs as it would have.
    const args = /^add\s+(.*)$/s.exec(oneLine(block));
    const open = onError ? ':onerror mtmErr in={ ' : ':do { ';
    const close = onError ? ` } do={ :put ("${SKIP_TAG} ${n} " . $mtmErr) }` : ` } on-error={ :put "${SKIP_TAG} ${n}" }`;
    const guard = args
      ? `:local mtmN 0; :do { :set mtmN [:len [find ${args[1]}]] } on-error={}; `
        + `:if ($mtmN > 0) do={ :put "${SKIP_TAG} ${n} ${ALREADY}" } else={ `
      : '';
    const wrapped = [open + guard + block[0].trimStart(), ...block.slice(1)];
    wrapped[wrapped.length - 1] += (args ? ' }' : '') + close;
    out.push(...wrapped);
    i++;
  }
  return { script: out.join('\n'), commands };
}

/** Take the skip reports out of /import's output: the rest is the usual result. */
export function extractSkips(output: string, commands: Map<number, string>): { rest: string; skipped: SkippedLine[] } {
  const skipped: SkippedLine[] = [];
  const rest: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const m = new RegExp(`^\\s*${SKIP_TAG} (\\d+)(?: (.*))?$`).exec(raw);
    if (!m) { rest.push(raw); continue; }
    const line = Number(m[1]);
    // Without the position RouterOS appends: " (/disk/add (parent); line 4)".
    const error = m[2] ? m[2].replace(/\s*\(\/[^;]*;\s*line \d+\)\s*$/, '').trim().slice(0, 300) || null : null;
    skipped.push({ line, command: commands.get(line) ?? '', error });
  }
  return { rest: rest.join('\n'), skipped };
}

/** The restore options in a request body, checked: `sections` and `skip_existing`. */
export function restoreOptions(body: unknown): { sections?: RscSectionKey[]; skipExisting?: boolean } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const out: { sections?: RscSectionKey[]; skipExisting?: boolean } = {};
  if (b.sections !== undefined) {
    if (!Array.isArray(b.sections) || b.sections.length === 0 || !b.sections.every((s) => RSC_SECTION_KEYS.includes(s as RscSectionKey))) {
      return { error: `sections must be a non-empty list of: ${RSC_SECTION_KEYS.join(', ')}` };
    }
    out.sections = [...new Set(b.sections as RscSectionKey[])];
  }
  if (b.skip_existing !== undefined) {
    if (typeof b.skip_existing !== 'boolean') return { error: 'skip_existing must be true or false' };
    out.skipExisting = b.skip_existing;
  }
  return out;
}
