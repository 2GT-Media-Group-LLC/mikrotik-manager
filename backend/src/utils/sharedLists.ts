/**
 * Shared address lists (#709), without I/O: checking the entries and working
 * out what one router needs. The list kept in the manager is the one that
 * counts, for the addresses in it; whatever else the router has under the same
 * name is left alone, unless the list is set to replace it.
 */
import net from 'net';
import { entryKey, listNameError } from './geoLists';
import { BANNED_LIST } from './firewallPresets';

export type SharedFamily = 'ipv4' | 'ipv6';
export interface SharedEntry { address: string; comment: string; disabled: boolean }

/** Written with a restore point armed each time, so kept to what a person maintains. */
export const MAX_SHARED_ENTRIES = 1000;

/** RouterOS allows more in a list's name than MikroMan's own lists use: an existing list keeps its name. */
export function sharedListNameError(name: string): string | null {
  if (!name) return 'Give the list its name on the routers.';
  if (name === BANNED_LIST) return listNameError(name);
  // eslint-disable-next-line no-control-regex
  if (name.length > 63 || /[\x00-\x1f"\\!,]/.test(name)) return 'A list name is up to 63 characters, without quotes, commas, backslashes or exclamation marks.';
  return null;
}

const v4ToInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const intToV4 = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

function v6Groups(ip: string): number[] | null {
  if (net.isIPv6(ip) === false || ip.includes('%')) return null;
  // The URL parser writes any valid IPv6 address the short, standard way.
  const short = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const [head, tail] = short.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const all = short.includes('::') ? [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t] : h;
  return all.map((g) => parseInt(g, 16));
}
const v6Text = (groups: number[]) => new URL(`http://[${groups.map((g) => g.toString(16)).join(':')}]/`).hostname.slice(1, -1);

/**
 * An address as RouterOS will show it, or why it can't be one: the network of
 * a prefix rather than a host in it, no /32 or /128. Otherwise every look at
 * the router would find a difference that isn't there.
 */
export function normalizeEntryAddress(raw: string, family: SharedFamily): { ok: true; address: string } | { ok: false; error: string } {
  const text = raw.trim();
  const bad = (why: string) => ({ ok: false as const, error: `${text || 'An empty line'}: ${why}` });
  if (!text) return bad('give an address');
  const isIp = family === 'ipv4' ? net.isIPv4 : net.isIPv6;
  const other = family === 'ipv4' ? net.isIPv6 : net.isIPv4;
  const [base, len, more] = text.split('/');
  if (more !== undefined) return bad('not an address or a network');
  if (other(base) || other(text.split('-')[0])) return bad(`this list holds ${family === 'ipv4' ? 'IPv4' : 'IPv6'} addresses`);
  if (isIp(base)) {
    const max = family === 'ipv4' ? 32 : 128;
    if (len !== undefined && (!/^\d{1,3}$/.test(len) || Number(len) > max)) return bad(`the prefix length goes from 0 to ${max}`);
    const bits = len === undefined ? max : Number(len);
    let net0: string;
    if (family === 'ipv4') {
      const size = 2 ** (32 - bits);
      net0 = intToV4(Math.floor(v4ToInt(base) / size) * size);
    } else {
      const g = v6Groups(base);
      if (!g) return bad('not an IPv6 address');
      net0 = v6Text(g.map((x, i) => {
        const keep = Math.min(16, Math.max(0, bits - i * 16));
        return x & (0xffff << (16 - keep)) & 0xffff;
      }));
    }
    return { ok: true, address: bits === max ? net0 : `${net0}/${bits}` };
  }
  const ends = text.split('-').map((x) => x.trim());
  if (ends.length === 2 && isIp(ends[0]) && isIp(ends[1])) {
    if (family === 'ipv4') {
      if (v4ToInt(ends[0]) > v4ToInt(ends[1])) return bad('the range ends before it starts');
      return { ok: true, address: `${intToV4(v4ToInt(ends[0]))}-${intToV4(v4ToInt(ends[1]))}` };
    }
    const [a, b] = ends.map((x) => v6Groups(x));
    if (!a || !b) return bad('not an IPv6 range');
    const i = a.findIndex((x, n) => x !== b[n]);
    if (i >= 0 && a[i] > b[i]) return bad('the range ends before it starts');
    return { ok: true, address: `${v6Text(a)}-${v6Text(b)}` };
  }
  // A host name, which the router looks up itself. Not something that was meant as an address.
  if (/^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i.test(text)) return { ok: true, address: text.toLowerCase() };
  return bad('not an address, a network such as 192.0.2.0/24, a range or a host name');
}

/** The entries as given in a request, checked and written RouterOS's way. */
export function parseEntries(raw: unknown, family: SharedFamily): { ok: true; entries: SharedEntry[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: 'entries must be a list.' };
  if (raw.length > MAX_SHARED_ENTRIES) return { ok: false, error: `A shared list holds up to ${MAX_SHARED_ENTRIES} entries.` };
  const out: SharedEntry[] = [];
  const seen = new Set<string>();
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') return { ok: false, error: 'Each entry needs an address.' };
    const a = normalizeEntryAddress(String(r.address ?? ''), family);
    if (!a.ok) return { ok: false, error: a.error };
    if (seen.has(a.address)) return { ok: false, error: `${a.address} is in the list twice.` };
    seen.add(a.address);
    // eslint-disable-next-line no-control-regex
    const comment = String(r.comment ?? '').replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, 255);
    out.push({ address: a.address, comment, disabled: r.disabled === true });
  }
  return { ok: true, entries: out };
}

type Row = Record<string, string>;
export interface SharedPlan {
  add: SharedEntry[];
  /** Already there with another comment, or on where the list has it off. */
  set: { id: string; address: string; fields: Record<string, string> }[];
  remove: { id: string; address: string }[];
  /** On the router under this name, not in the list, and left alone. */
  others: string[];
  /** In the list, but the router has it as a dynamic entry, so it can't be added. */
  blocked: string[];
}

const key = (address: string, family: SharedFamily): string => {
  const n = normalizeEntryAddress(address, family);
  return n.ok ? n.address : entryKey(address);
};

/** What one router's list needs. `owned` is what the manager put there before; `desired` null takes that off. */
export function planSharedSync(current: Row[], desired: SharedEntry[] | null, owned: string[], opts: { family: SharedFamily; replaceOthers: boolean }): SharedPlan {
  const want = new Map((desired ?? []).map((e) => [e.address, e]));
  const mine = new Set(owned);
  const plan: SharedPlan = { add: [], set: [], remove: [], others: [], blocked: [] };
  const have = new Set<string>();
  const dynamic = new Set<string>();
  for (const r of current) {
    const address = key(r['address'] ?? '', opts.family);
    // Rules, timeouts and host names make these; they are never the manager's.
    if (r['dynamic'] === 'true') { dynamic.add(address); continue; }
    const w = want.get(address);
    if (w) {
      have.add(address);
      const fields: Record<string, string> = {};
      if ((r['comment'] ?? '') !== w.comment) fields.comment = w.comment;
      if ((r['disabled'] === 'true') !== w.disabled) fields.disabled = w.disabled ? 'yes' : 'no';
      if (Object.keys(fields).length) plan.set.push({ id: r['.id'], address, fields });
    } else if (mine.has(address) || (desired && opts.replaceOthers)) {
      plan.remove.push({ id: r['.id'], address });
    } else plan.others.push(address);
  }
  for (const e of want.values()) {
    if (have.has(e.address)) continue;
    if (dynamic.has(e.address)) plan.blocked.push(e.address); else plan.add.push(e);
  }
  return plan;
}

export const planSize = (p: SharedPlan): number => p.add.length + p.set.length + p.remove.length;
