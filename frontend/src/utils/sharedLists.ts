import type { SharedListEntry, SharedListPlan } from '../services/api';

/**
 * Entries pasted as text, one a line: an address, then anything after a space,
 * comma, tab or # as its comment. The server checks the addresses.
 */
export function parsePasted(text: string): SharedListEntry[] {
  const out: SharedListEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    // "192.0.2.1 - 192.0.2.9" is one range, not an address and a comment.
    const line = raw.trim().replace(/^([0-9a-f:.]+)\s*-\s*([0-9a-f:.]+)/i, '$1-$2');
    if (!line || line.startsWith('#')) continue;
    const m = /^([^\s,;#]+)[\s,;#]*(.*)$/.exec(line);
    if (m) out.push({ address: m[1], comment: m[2].trim(), disabled: false });
  }
  return out;
}

/** Entries added to those there: one already there keeps its place and settings. */
export function mergeEntries(current: SharedListEntry[], more: SharedListEntry[]): SharedListEntry[] {
  const kept = current.filter((e) => e.address.trim() || e.comment.trim());
  const have = new Set(kept.map((e) => e.address.trim().toLowerCase()));
  const out = [...kept];
  for (const e of more) {
    const k = e.address.trim().toLowerCase();
    if (have.has(k)) continue;
    have.add(k);
    out.push(e);
  }
  return out;
}

/** A router's own list as shared entries: the ones kept in its configuration, not those rules or timeouts made. */
export function fromRouter(rows: Record<string, string>[], name: string): SharedListEntry[] {
  return rows.filter((r) => r.list === name && r.dynamic !== 'true')
    .map((r) => ({ address: r.address ?? '', comment: r.comment ?? '', disabled: r.disabled === 'true' }));
}

/** What a sync would do on one router, in a few words. */
export function planText(p: SharedListPlan): string {
  const n = (k: number, what: string) => (k ? `${k} ${what}` : null);
  const parts = [n(p.add.length, 'to add'), n(p.change.length, 'to change'), n(p.remove.length, 'to remove')].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Nothing to change';
}
