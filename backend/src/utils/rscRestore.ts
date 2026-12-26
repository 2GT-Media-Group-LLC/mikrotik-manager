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
 *     what exists keeps its current settings. RouterOS only refuses a second
 *     copy in menus with a unique name, so an `add` identical to one in the
 *     device's current export is left out here.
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
/** What an add left out reports: the device has an identical entry. */
export const ALREADY = 'already there with the same settings';

/** A command spanning lines, as one line: the continuations joined. */
function oneLine(block: string[]): string {
  return block.map((l, k) => {
    const s = k ? l.trimStart() : l.trim();
    return k < block.length - 1 ? s.replace(/\\\s*$/, '') : s.trimEnd();
  }).join('');
}

/** Split `add` arguments at the spaces outside quotes. A backslash escapes the next character. */
function splitArgs(args: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === '\\') { cur += c + (args[++i] ?? ''); continue; }
    if (c === '"') quoted = !quoted;
    if (c === ' ' && !quoted) { if (cur) out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * An export leaves defaults out, except in the routing menus, which write
 * whatever was given when the entry was made: the same route is exported with
 * or without `distance=1`. Measured on RouterOS 7.25.3, IPv4 and IPv6.
 */
const ROUTE_DEFAULTS = new Set([
  'disabled=no', 'distance=1', 'scope=30', 'target-scope=10', 'routing-table=main', 'check-gateway=none', 'pref-src=""',
]);

function isWrittenDefault(menu: string, arg: string): boolean {
  if (menu === '/ip route' || menu === '/ipv6 route') return ROUTE_DEFAULTS.has(arg);
  return menu.startsWith('/routing ') && arg === 'disabled=no';
}

/** An `add` in its menu, the same whatever order its properties are in. Null for any other command. */
function addKey(menu: string, command: string): string | null {
  const args = /^add(?:\s+(.*))?$/s.exec(command);
  if (!args) return null;
  return JSON.stringify([menu, ...splitArgs(args[1] ?? '').filter((a) => !isWrittenDefault(menu, a)).sort()]);
}

/** Properties that say which entry a command is about, and never hold a secret. */
const HARMLESS = new Set([
  'name', 'default-name', 'interface', 'bridge', 'list', 'chain', 'action', 'protocol', 'address', 'src-address', 'dst-address',
  'src-port', 'dst-port', 'gateway', 'network', 'vlan-id', 'vlan-ids', 'mac-address', 'server', 'disabled',
]);

/**
 * A command for someone who may not read the backup it's from: its menu, what
 * it does and the values known to be harmless. Everything else is left out
 * rather than looked at, so a property nobody thought of stays hidden.
 */
export function withoutValues(menu: string, command: string): string {
  const [verb = '', ...args] = splitArgs(command);
  // An SNMP community's name is the community.
  const shown = menu === '/snmp community' ? []
    : args.filter((a) => /^[a-z-]+=/.test(a) && HARMLESS.has(a.slice(0, a.indexOf('='))));
  return [menu, /^[a-z-]+$/.test(verb) ? verb : '', ...shown].filter(Boolean).join(' ').slice(0, 160)
    + (shown.length < args.length ? ' (other values hidden)' : '');
}

type RscPart =
  | { kind: 'other'; line: string }
  | { kind: 'command'; line: number; menu: string; block: string[] };

/** An export as its commands, each with its line, menu and continuation lines, and the lines between them. */
function* rscParts(text: string): Generator<RscPart> {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let menu = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    const path = BLOCK_START.test(line);
    if (path) menu = t;
    if (t === '' || t.startsWith('#') || path) { yield { kind: 'other', line }; i++; continue; }
    const start = i;
    while (i < lines.length - 1 && /\\\s*$/.test(lines[i])) i++;
    yield { kind: 'command', line: start + 1, menu, block: lines.slice(start, i + 1) };
    i++;
  }
}

/** How many of each `add` an export has. */
function countAdds(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const part of rscParts(text)) {
    if (part.kind !== 'command') continue;
    const key = addKey(part.menu, oneLine(part.block));
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Wrap every command so a failure skips it and says so, instead of stopping
 * the import. A command spanning lines (a trailing backslash) is wrapped
 * whole. Menu paths, comments and blank lines are left as they are.
 *
 * `current` is the device's export as it is now. Menus with no unique name
 * (firewall rules, routes, policies) take a second copy without complaint, so
 * an add that's in it too is reported instead of run, once per copy there.
 * Exports are compared because RouterOS can't be asked: `find action=drop
 * chain=input` also matches a rule that drops only some of the input chain,
 * and one that's disabled.
 *
 * `hideValues`: `commands`, which the result lists, holds no value that could
 * be a secret.
 */
export function wrapForSkip(text: string, onError: boolean, current: string, hideValues = false): { script: string; commands: Map<number, string> } {
  const existing = countAdds(current);
  const out: string[] = [];
  const commands = new Map<number, string>();
  for (const part of rscParts(text)) {
    if (part.kind === 'other') { out.push(part.line); continue; }
    const { line: n, menu, block } = part;
    const flat = block.map((l) => l.trim().replace(/\\$/, '').trim()).join(' ');
    commands.set(n, hideValues ? withoutValues(menu, oneLine(block)) : flat.slice(0, 160));
    const key = addKey(menu, oneLine(block));
    const copies = key ? existing.get(key) ?? 0 : 0;
    if (key && copies > 0) {
      existing.set(key, copies - 1);
      // Blank lines stand in for the rest, so RouterOS's line numbers stay the backup's.
      out.push(`:put "${SKIP_TAG} ${n} ${ALREADY}"`, ...block.slice(1).map(() => ''));
      continue;
    }
    const open = onError ? ':onerror mtmErr in={ ' : ':do { ';
    const close = onError ? ` } do={ :put ("${SKIP_TAG} ${n} " . $mtmErr) }` : ` } on-error={ :put "${SKIP_TAG} ${n}" }`;
    const wrapped = [open + block[0].trimStart(), ...block.slice(1)];
    wrapped[wrapped.length - 1] += close;
    out.push(...wrapped);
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
    // Cut first: the device chose how long this is, and the pattern reads a long line many times over.
    const error = m[2] ? m[2].slice(0, 1000).replace(/\s*\(\/[^;]*;\s*line \d+\)\s*$/, '').trim().slice(0, 300) || null : null;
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
