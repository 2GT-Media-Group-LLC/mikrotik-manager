/**
 * Country and AS address lists (#594), without I/O: which address ranges a
 * selection of countries or autonomous systems covers, in the fewest CIDRs,
 * and what to add and remove to bring a router's list in line.
 *
 * The country is the one the AS is registered in (iptoasn.com), not where
 * each address is used: close for most networks, not a geolocation database.
 */
import type { AsnTable } from './asnDatabase';

export type ListKind = 'country' | 'asn';
export type ListFamily = 'ipv4' | 'ipv6' | 'both';

/**
 * Entries MikroMan keeps in a list carry this comment, followed by the
 * list's notes when it has some ("mtm-geo: BG_SK", Stanley in Discussion #85);
 * any others are left alone.
 */
export const LIST_MARKER = 'mtm-geo';

/** The comment a list's entries carry: the marker, and the first line of its notes. */
export function entryComment(notes: string | null | undefined): string {
  // Control characters and quotes left out: the comment is one plain line.
  const first = [...(notes ?? '').split(/\r?\n/)[0]].filter((ch) => ch >= ' ' && ch !== '"' && ch !== '\x7f').join('').trim().slice(0, 100);
  return first ? `${LIST_MARKER}: ${first}` : LIST_MARKER;
}

/** Whether an entry's comment says MikroMan keeps it, with or without notes. */
export const isOurEntry = (comment: string | undefined): boolean =>
  comment === LIST_MARKER || (comment ?? '').startsWith(`${LIST_MARKER}: `);
/** More than this many entries in one list is refused: a router holds them in RAM and in its config. */
export const MAX_ENTRIES = 200_000;

/** A RouterOS address-list name MikroMan may own. */
export function listNameError(name: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name)) return 'A list name is 1 to 63 letters, digits, dots, dashes or underscores, such as geo-allow.';
  if (name === 'mtm-banned') return 'That list is brute-force protection\'s.';
  return null;
}

/** Country codes ("nl", "US ") or AS numbers ("AS13335", "15169"), checked and normalised. */
export function parseCodes(kind: ListKind, raw: unknown): { ok: true; codes: string[] } | { ok: false; error: string } {
  const items = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
  if (!items.length) return { ok: false, error: kind === 'country' ? 'Choose at least one country.' : 'Give at least one AS number.' };
  if (items.length > 300) return { ok: false, error: 'At most 300 at a time.' };
  const out = new Set<string>();
  for (const it of items) {
    if (kind === 'country') {
      const c = it.toUpperCase();
      if (!/^[A-Z]{2}$/.test(c)) return { ok: false, error: `${it} isn't a two-letter country code.` };
      out.add(c);
    } else {
      const m = /^(?:AS)?(\d{1,10})$/i.exec(it);
      const n = m ? Number(m[1]) : NaN;
      if (!(n >= 1 && n <= 4294967295)) return { ok: false, error: `${it} isn't an AS number.` };
      out.add(String(n));
    }
  }
  return { ok: true, codes: [...out].sort() };
}

const big = (hi: bigint, lo: bigint) => (hi << 64n) | lo;

/** The ranges a selection covers, merged where they touch: IPv4 as numbers, IPv6 as BigInt. */
export function selectionRanges(t: AsnTable, kind: ListKind, codes: string[]): { v4: [number, number][]; v6: [bigint, bigint][] } {
  const want = new Set(codes);
  const match = (asn: number) => (kind === 'asn' ? want.has(String(asn)) : want.has(t.orgs.get(asn)?.country ?? ''));
  const v4: [number, number][] = [];
  for (let i = 0; i < t.v4Start.length; i++) {
    if (!match(t.v4Asn[i])) continue;
    const s = t.v4Start[i]; const e = t.v4End[i];
    const last = v4[v4.length - 1];
    if (last && s <= last[1] + 1) { if (e > last[1]) last[1] = e; } else v4.push([s, e]);
  }
  const v6: [bigint, bigint][] = [];
  for (let i = 0; i < t.v6StartHi.length; i++) {
    if (!match(t.v6Asn[i])) continue;
    const s = big(t.v6StartHi[i], t.v6StartLo[i]); const e = big(t.v6EndHi[i], t.v6EndLo[i]);
    const last = v6[v6.length - 1];
    if (last && s <= last[1] + 1n) { if (e > last[1]) last[1] = e; } else v6.push([s, e]);
  }
  return { v4, v6 };
}

const v4Text = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
function v6Text(n: bigint): string {
  const g: number[] = [];
  for (let i = 7; i >= 0; i--) g.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  let best = -1; let len = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i; while (j < 8 && g[j] === 0) j++;
    if (j - i > len && j - i > 1) { best = i; len = j - i; }
    i = j;
  }
  const h = g.map((x) => x.toString(16));
  return best < 0 ? h.join(':') : `${h.slice(0, best).join(':')}::${h.slice(best + len).join(':')}`;
}

/** A range as the fewest CIDRs; a single address without /32 or /128, as RouterOS shows it. */
export function rangeToCidrs(lo: bigint, hi: bigint, bits: 32 | 128): string[] {
  const out: string[] = [];
  const text = (n: bigint) => (bits === 32 ? v4Text(Number(n)) : v6Text(n));
  let cur = lo;
  while (cur <= hi) {
    // The largest block aligned at cur that doesn't pass hi.
    let size = 0;
    while (size < bits && ((cur >> BigInt(size)) & 1n) === 0n && cur + (1n << BigInt(size + 1)) - 1n <= hi) size++;
    const prefix = bits - size;
    out.push(prefix === bits ? text(cur) : `${text(cur)}/${prefix}`);
    cur += 1n << BigInt(size);
  }
  return out;
}

/** The entries a list should hold for a family choice. */
export function desiredEntries(t: AsnTable, kind: ListKind, codes: string[], family: ListFamily): { v4: string[]; v6: string[] } {
  const r = selectionRanges(t, kind, codes);
  return {
    v4: family === 'ipv6' ? [] : r.v4.flatMap(([lo, hi]) => rangeToCidrs(BigInt(lo), BigInt(hi), 32)),
    v6: family === 'ipv4' ? [] : r.v6.flatMap(([lo, hi]) => rangeToCidrs(lo, hi, 128)),
  };
}

/** How RouterOS writes an entry: no /32 or /128, IPv6 in lower case. */
export function entryKey(address: string): string {
  const a = address.trim().toLowerCase();
  return a.includes(':') ? a.replace(/\/128$/, '') : a.replace(/\/32$/, '');
}

/**
 * What to change in a router's list: add what's missing, remove MikroTik
 * Manager's own entries that shouldn't be there, and relabel its own entries
 * whose comment isn't the list's (the notes changed). Entries someone else
 * added (another comment, or dynamic ones) are never removed, and not added again.
 */
export function planListSync(current: Record<string, string>[], desired: string[], comment: string = LIST_MARKER): { add: string[]; remove: string[]; relabel: string[] } {
  const want = new Set(desired.map(entryKey));
  const have = new Set<string>();
  const remove: string[] = [];
  const relabel: string[] = [];
  for (const r of current) {
    const k = entryKey(r['address'] ?? '');
    const ours = isOurEntry(r['comment']) && r['dynamic'] !== 'true';
    if (ours && (!want.has(k) || have.has(k))) { if (r['.id']) remove.push(r['.id']); continue; }
    if (ours && r['comment'] !== comment && r['.id']) relabel.push(r['.id']);
    have.add(k);
  }
  return { add: desired.filter((d) => !have.has(entryKey(d))), remove, relabel };
}

/**
 * What one entry takes on a router (#715). Measured on RouterOS 7.25.3 with
 * 10,000 entries: 90 bytes of storage for IPv4 and 100 for IPv6 with the plain
 * marker, a byte more for each character of the comment, and about 250 bytes
 * of memory. An RB4011 used half that storage, so this errs on the safe side.
 */
export const entryStorageBytes = (comment: string = LIST_MARKER): number => 95 + comment.length;
const ENTRY_MEMORY_BYTES = 250;
const KiB = 1024;
const MiB = 1024 * KiB;

const size = (n: number) => (n >= MiB ? `${(n / MiB).toFixed(1)} MB` : `${Math.round(n / KiB)} KB`);

/**
 * Why a router has no room for what a sync would add, or null. Its storage
 * holds the whole configuration: once that's full, RouterOS can't save or even
 * delete anything, so some is always left free. `resource` is
 * /system/resource; a value the router doesn't report isn't held against it.
 */
export function listRoomProblem(
  resource: Record<string, string> | undefined, change: { add: number; remove: number; relabel: number }, comment: string = LIST_MARKER,
): string | null {
  const grow = change.add - change.remove;
  // What a removal gives back is counted low, for the same reason.
  const storage = change.add * entryStorageBytes(comment) + change.relabel * Math.max(0, comment.length - LIST_MARKER.length)
    - change.remove * (entryStorageBytes() / 2);
  const short = (what: string, free: number, total: number, need: number, reserve: number): string | null =>
    (!Number.isFinite(free) || !(total > 0) || need <= 0 || free >= need + reserve ? null
      : `It has ${size(free)} of ${what} free. This needs about ${size(need)}, and ${size(reserve)} has to stay free.`);
  const n = (k: string) => Number.parseInt(resource?.[k] ?? '', 10);
  const hdd = n('total-hdd-space');
  return short('storage', n('free-hdd-space'), hdd, storage, Math.max(512 * KiB, hdd * 0.02))
    ?? short('memory', n('free-memory'), n('total-memory'), grow * ENTRY_MEMORY_BYTES, 16 * MiB);
}

/** Whether an address falls in any of the entries (CIDRs or single addresses), for the lockout check. */
export function inEntries(ip: string, entries: string[]): boolean {
  const toBig = (s: string): { n: bigint; bits: 32 | 128 } | null => {
    if (s.includes(':')) {
      const parts = s.split('::');
      const head = parts[0] ? parts[0].split(':') : [];
      const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
      const groups = parts.length > 1 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
      if (groups.length !== 8) return null;
      return { n: groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g || '0', 16)), 0n), bits: 128 };
    }
    const o = s.split('.').map(Number);
    if (o.length !== 4 || o.some((x) => !(x >= 0 && x <= 255))) return null;
    return { n: BigInt(((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3]), bits: 32 };
  };
  const a = toBig(ip);
  if (!a) return false;
  return entries.some((e) => {
    const [base, len] = e.split('/');
    const b = toBig(base);
    if (!b || b.bits !== a.bits) return false;
    const prefix = len === undefined ? b.bits : Number(len);
    const shift = BigInt(b.bits - prefix);
    return (a.n >> shift) === (b.n >> shift);
  });
}
