/**
 * Variables in command templates (#655): `{{var:name}}`, filled in from a form
 * when the template runs.
 *
 * The same rules as the server (backend/src/utils/commandVariables.ts), so the
 * form refuses a value with its reason before anything is sent. Values land
 * inside RouterOS command text: line breaks, `;`, quotes, backslashes, `$`,
 * square and curly brackets are refused everywhere, and where the template
 * puts the placeholder outside quotes, spaces, `#` and round brackets too.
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

/** How each type is named in the template editor. */
export const VAR_TYPE_LABELS: Record<VarType, string> = {
  text: 'Text',
  ip: 'IP address',
  cidr: 'Address with prefix (CIDR)',
  vlan: 'VLAN ID',
  integer: 'Whole number',
  interface: 'Interface',
};

/** Example values for a type, shown as the field's placeholder. */
export const VAR_TYPE_EXAMPLES: Record<VarType, string> = {
  text: '',
  ip: '192.0.2.1',
  cidr: '192.0.2.1/24',
  vlan: '1–4094',
  integer: '',
  interface: 'ether1',
};

/**
 * The interface names every device has, sorted. A device with none known
 * (not read yet) doesn't count, as on the server; null when none is known.
 */
export function commonInterfaces(lists: readonly (readonly string[])[]): string[] | null {
  const known = lists.filter((l) => l.length > 0);
  if (known.length === 0) return null;
  const common = known.slice(1).reduce<string[]>((acc, l) => acc.filter((n) => l.includes(n)), [...new Set(known[0])]);
  return common.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** One definition per variable the command uses, in order: the template's, or plain text. */
export function defsFor(command: string, defs: readonly VarDef[] = []): VarDef[] {
  const byName = new Map(defs.map((d) => [d.name, d]));
  return variableNames(command).map((name) => byName.get(name) ?? { name, label: '', type: 'text', default: '' });
}

/** The value a variable will get: what's typed, trimmed, or its default. */
export function effectiveValue(def: VarDef, values: Record<string, string>): string {
  return (values[def.name] ?? '').trim() || def.default;
}

/**
 * Why each value can't be used, by variable; empty when all can. With
 * `interfaces`, an interface variable must be one of them.
 */
export function formErrors(command: string, defs: readonly VarDef[], values: Record<string, string>,
  interfaces?: readonly string[] | null): Record<string, string> {
  const quoted = quotedEverywhere(command);
  const errors: Record<string, string> = {};
  for (const def of defsFor(command, defs)) {
    const value = effectiveValue(def, values);
    const why = checkValue(value, def.type, quoted.get(def.name) ?? false);
    if (why) errors[def.name] = why;
    else if (def.type === 'interface' && interfaces?.length && !interfaces.includes(value)) {
      errors[def.name] = 'Choose an interface the selected devices have.';
    }
  }
  return errors;
}
