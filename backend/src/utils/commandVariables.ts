/**
 * Variables in command templates (#655): `{{var:name}}`, filled in from a form
 * when the template runs, so one template can describe a whole site role.
 *
 * Values land inside RouterOS command text, so they're checked before they're
 * put there. Whoever fills the form can run any command anyway (running is for
 * admins), so this isn't about privilege: it's so a typo or a pasted value
 * can't end a quoted string, start another command or add a parameter nobody
 * reviewed. What's refused:
 *
 * - Everywhere: line breaks and other control characters (a new command),
 *   `;` (another command), `"` and `\` (the end of a quoted string, or an
 *   escape), `$` (a variable or `$[...]` command inside a string), `[ ]`
 *   (a command's output) and `{ }` (a script block, or another placeholder:
 *   a value can't smuggle in `{{secret:...}}`).
 * - Where the template puts the placeholder outside quotes: also spaces (a
 *   second parameter), `#` (a comment) and `( )` (an expression).
 *
 * The frontend has the same rules (frontend/src/utils/commandVariables.ts),
 * to refuse a value in the form with its reason before the server does.
 */

export const VAR_TYPES = ['text', 'ip', 'cidr', 'vlan', 'integer', 'interface'] as const;
export type VarType = (typeof VAR_TYPES)[number];

export interface VarDef {
  name: string;
  /** Shown in the form instead of the name; '' for none. */
  label: string;
  type: VarType;
  /** Used when the form leaves the field empty; '' for none. */
  default: string;
}

const NAME_CHARS = /^[A-Za-z0-9_-]{1,64}$/;
// Names an object already has (constructor, __proto__): as a key they'd read
// the object's own machinery, not a value.
const RESERVED = new Set(Object.getOwnPropertyNames(Object.prototype));
export const VAR_NAME = { test: (name: string): boolean => NAME_CHARS.test(name) && !RESERVED.has(name) };
const VAR_REF = /\{\{\s*var:([A-Za-z0-9_-]{1,64})\s*\}\}/g;
/** Anything that looks like it was meant as a variable. */
const VAR_LIKE = /\{\{\s*var\s*:/gi;

export const MAX_VALUE = 255;
export const MAX_LABEL = 100;
export const MAX_VARIABLES = 100;

/** Whether a command has variables, or anything written like one. */
export function hasVariables(command: string): boolean {
  return /\{\{\s*var\s*:/i.test(command);
}

/** The variable names a command uses, in order, without repeats. */
export function variableNames(command: string): string[] {
  return [...new Set([...command.matchAll(VAR_REF)].map((m) => m[1]).filter((n) => !RESERVED.has(n)))];
}

/**
 * A reason when the command has something that starts like a variable but
 * isn't one (`{{var:two words}}`, `{{VAR:x}}`), which would otherwise reach
 * the device as it is. Null when there's none.
 */
export function malformedVariable(command: string): string | null {
  const reserved = [...command.matchAll(VAR_REF)].map((m) => m[1]).find((n) => RESERVED.has(n));
  if (reserved) return `${reserved} can’t be used as a variable name. Choose another.`;
  const like = [...command.matchAll(VAR_LIKE)].length;
  const real = [...command.matchAll(VAR_REF)].length;
  return like > real
    ? 'A variable isn’t written right. Use {{var:name}}, with a name of letters, digits, dash and underscore.'
    : null;
}

/**
 * For each variable, whether every place it's used is inside a double-quoted
 * string. A quote is ended by the next unescaped quote on the same line.
 */
export function quotedEverywhere(command: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const line of command.split('\n')) {
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line.charAt(i);
      if (ch === '\\') { i++; continue; }
      if (ch === '"') { inQuote = !inQuote; continue; }
      if (ch === '{' && line.charAt(i + 1) === '{') {
        const m = /^\{\{\s*var:([A-Za-z0-9_-]{1,64})\s*\}\}/.exec(line.slice(i));
        if (m) {
          out.set(m[1], (out.get(m[1]) ?? true) && inQuote);
          i += m[0].length - 1;
        }
      }
    }
  }
  return out;
}

const V4_OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const V4 = new RegExp(`^${V4_OCTET}(\\.${V4_OCTET}){3}$`);
const HEX_GROUP = /^[0-9A-Fa-f]{1,4}$/;

export function isIPv4(s: string): boolean {
  return V4.test(s);
}

export function isIPv6(s: string): boolean {
  if (s.length > 45 || !/^[0-9A-Fa-f:.]+$/.test(s)) return false;
  const lastColon = s.lastIndexOf(':');
  if (lastColon < 0) return false;
  let body = s;
  if (s.includes('.')) {
    // An IPv4 tail (::ffff:192.0.2.1) counts as the last two groups.
    if (!isIPv4(s.slice(lastColon + 1))) return false;
    body = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const parts = body.split('::');
  if (parts.length > 2) return false;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  if (![...head, ...tail].every((g) => HEX_GROUP.test(g))) return false;
  const n = head.length + tail.length;
  return parts.length === 2 ? n <= 7 : n === 8;
}

function isCidr(s: string): boolean {
  const slash = s.indexOf('/');
  if (slash < 0) return false;
  const addr = s.slice(0, slash);
  const len = s.slice(slash + 1);
  if (!/^\d{1,3}$/.test(len)) return false;
  const n = Number(len);
  if (isIPv4(addr)) return n <= 32;
  if (isIPv6(addr)) return n <= 128;
  return false;
}

// C0 and C1 controls, DEL, and the Unicode line and paragraph separators.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const ALWAYS: [RegExp, string][] = [
  [CONTROL, 'line breaks or control characters'],
  [/;/, 'a semicolon'],
  [/"/, 'a double quote'],
  [/\\/, 'a backslash'],
  [/\$/, 'a $'],
  [/[[\]]/, 'square brackets'],
  [/[{}]/, 'curly brackets'],
];
const UNQUOTED: [RegExp, string][] = [
  [/\s/, 'spaces here, since the template uses it outside quotes'],
  [/#/, 'a # here, since the template uses it outside quotes'],
  [/[()]/, 'brackets here, since the template uses it outside quotes'],
];

/**
 * Why a value can't be used, or null when it can. `quoted`: every use of the
 * variable is inside a double-quoted string. The value is taken as it is;
 * trim it first.
 */
export function checkValue(value: string, type: VarType, quoted: boolean): string | null {
  if (typeof value !== 'string' || value === '') return 'Needs a value.';
  if (value.length > MAX_VALUE) return `Up to ${MAX_VALUE} characters.`;
  for (const [re, what] of [...ALWAYS, ...(quoted ? [] : UNQUOTED)]) {
    if (re.test(value)) return `Can’t contain ${what}.`;
  }
  switch (type) {
    case 'ip':
      return isIPv4(value) || isIPv6(value) ? null : 'Enter an IP address, like 192.0.2.1 or 2001:db8::1.';
    case 'cidr':
      return isCidr(value) ? null : 'Enter an address with a prefix length, like 192.0.2.0/24 or 2001:db8::/64.';
    case 'vlan':
      return /^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= 4094 ? null : 'Enter a VLAN ID from 1 to 4094.';
    case 'integer':
      return /^-?\d{1,15}$/.test(value) ? null : 'Enter a whole number.';
    default:
      return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The definitions to keep with a template: one per variable its command uses,
 * in the order they first appear. Definitions for names the command doesn't
 * use are dropped; a name without one is plain text with no default.
 */
export function parseVariableDefs(raw: unknown, command: string): { defs: VarDef[] } | { error: string } {
  const malformed = malformedVariable(command);
  if (malformed) return { error: malformed };
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) return { error: 'variables must be a list.' };
  const list = (raw ?? []) as unknown[];
  if (list.length > MAX_VARIABLES) return { error: `Up to ${MAX_VARIABLES} variables.` };
  const given = new Map<string, VarDef>();
  for (const item of list) {
    if (!isRecord(item)) return { error: 'Each variable needs a name.' };
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!VAR_NAME.test(name)) return { error: 'A variable name uses letters, digits, dash and underscore, up to 64.' };
    if (given.has(name)) return { error: `The variable ${name} is listed twice.` };
    const type = item.type === undefined || item.type === null || item.type === '' ? 'text' : item.type;
    if (!(VAR_TYPES as readonly unknown[]).includes(type)) return { error: `${name}: the type must be one of ${VAR_TYPES.join(', ')}.` };
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (label.length > MAX_LABEL) return { error: `${name}: a label is up to ${MAX_LABEL} characters.` };
    if (CONTROL.test(label)) return { error: `${name}: a label can’t contain line breaks or control characters.` };
    if (item.default !== undefined && item.default !== null && typeof item.default !== 'string') return { error: `${name}: the default must be text.` };
    const def = typeof item.default === 'string' ? item.default.trim() : '';
    given.set(name, { name, label, type: type as VarType, default: def });
  }
  const quoted = quotedEverywhere(command);
  const defs: VarDef[] = [];
  for (const name of variableNames(command)) {
    const d = given.get(name) ?? { name, label: '', type: 'text' as VarType, default: '' };
    if (d.default) {
      const why = checkValue(d.default, d.type, quoted.get(name) ?? false);
      if (why) return { error: `Default for ${d.label || name}: ${why}` };
    }
    defs.push(d);
  }
  return { defs };
}

/**
 * The command with its variables filled in, and the value each got; or, per
 * variable, why it couldn't be. A value left empty takes the default; with no
 * default it's an error, never a placeholder left in the command. `defs` are
 * the template's; a variable without one is plain text with no default.
 */
export function fillVariables(command: string, defs: readonly VarDef[], values: unknown):
  { text: string; values: Record<string, string> } | { errors: Record<string, string> } {
  const malformed = malformedVariable(command);
  if (malformed) return { errors: { _: malformed } };
  const names = variableNames(command);
  if (names.length === 0) return { text: command, values: {} };
  const given = isRecord(values) ? values : {};
  const byName = new Map(defs.map((d) => [d.name, d]));
  const quoted = quotedEverywhere(command);
  const used: Record<string, string> = {};
  const errors: Record<string, string> = {};
  for (const name of names) {
    const def = byName.get(name);
    const raw = given[name];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') { errors[name] = 'Must be text.'; continue; }
    const value = (typeof raw === 'string' ? raw.trim() : '') || def?.default || '';
    const why = checkValue(value, def?.type ?? 'text', quoted.get(name) ?? false);
    if (why) errors[name] = why;
    else used[name] = value;
  }
  if (Object.keys(errors).length) return { errors };
  return { text: command.replace(VAR_REF, (_m, n: string) => used[n]), values: used };
}

/** Definitions as stored (JSONB), tolerating anything odd in an old row. */
export function storedDefs(raw: unknown): VarDef[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is VarDef => isRecord(d) && typeof d.name === 'string' && VAR_NAME.test(d.name)
    && (VAR_TYPES as readonly unknown[]).includes(d.type))
    .map((d) => ({ name: d.name, label: typeof d.label === 'string' ? d.label : '', type: d.type, default: typeof d.default === 'string' ? d.default : '' }));
}
