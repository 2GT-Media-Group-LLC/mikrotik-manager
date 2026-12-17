/**
 * Sorting a device's route tables by a column, as in Winbox, or by several
 * with Shift-click (#638), remembered in this browser per table.
 */
import { useState } from 'react';
import type { SortDir } from '../components/common/SortableHeader';

export type RouteColumn = 'dst' | 'gateway' | 'interface' | 'table' | 'distance' | 'status' | 'comment';
export interface RouteSort { key: RouteColumn; dir: SortDir }
/** What a row gives each column, whichever table it's from. */
export interface RouteKeys { dst: string; gateway: string; interface: string; table: string; distance: string; active: boolean; comment: string }

const COLUMNS: RouteColumn[] = ['dst', 'gateway', 'interface', 'table', 'distance', 'status', 'comment'];

/** An address or prefix as numbers, so 10.2.0.0/16 sorts before 10.10.0.0/16, as addresses do. */
function addressKey(v: string): (number | string)[] | null {
  const [ip, len] = v.split('/');
  const four = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip ?? '');
  if (four) return [4, ...four.slice(1).map(Number), len !== undefined ? Number(len) : 32];
  if (ip && ip.includes(':') && /^[0-9a-f:]+$/i.test(ip)) {
    const [head, tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
    return [6, ...groups.map((g) => parseInt(g || '0', 16)), len !== undefined ? Number(len) : 128];
  }
  return null;
}

function compareText(a: string, b: string): number {
  // Empty last, whichever way.
  if (!a !== !b) return a ? -1 : 1;
  const ka = addressKey(a);
  const kb = addressKey(b);
  if (ka && kb) {
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const x = ka[i] ?? -1; const y = kb[i] ?? -1;
      if (x !== y) return (x as number) - (y as number);
    }
    return 0;
  }
  if (ka !== kb && (ka || kb)) return ka ? -1 : 1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** One column's comparison, ascending. */
function compareBy(a: RouteKeys, b: RouteKeys, key: RouteColumn): number {
  switch (key) {
    case 'distance': return (Number(a.distance) || 0) - (Number(b.distance) || 0);
    case 'status': return Number(b.active) - Number(a.active);
    default: return compareText(a[key], b[key]);
  }
}

/**
 * Compare by each column in turn: the first decides, the next breaks its ties,
 * and so on (#638). Rows still equal keep destination order, in the first
 * column's direction.
 */
export function compareRoutes(a: RouteKeys, b: RouteKeys, sorts: RouteSort | RouteSort[]): number {
  const list = Array.isArray(sorts) ? sorts : [sorts];
  for (const s of list) {
    const c = compareBy(a, b, s.key);
    if (c !== 0) return s.dir === 'asc' ? c : -c;
  }
  if (list.some((s) => s.key === 'dst')) return 0;
  const c = compareText(a.dst, b.dst);
  return (list[0]?.dir ?? 'asc') === 'asc' ? c : -c;
}

export function sortRoutes<T>(rows: T[], keys: (r: T) => RouteKeys, s: RouteSort | RouteSort[]): T[] {
  return [...rows].sort((x, y) => compareRoutes(keys(x), keys(y), s));
}

/** The most columns sorted on at once. */
export const MAX_SORTS = 3;

/**
 * The sort after a header click. A plain click sorts by that column alone, or
 * turns it round when it already is. With Shift held, the column is added
 * after the others, or turned round when it's among them (#638).
 */
export function nextSorts(cur: RouteSort[], key: RouteColumn, add: boolean): RouteSort[] {
  const flip = (s: RouteSort): RouteSort => ({ key: s.key, dir: s.dir === 'asc' ? 'desc' : 'asc' });
  if (!add) return cur.length === 1 && cur[0].key === key ? [flip(cur[0])] : [{ key, dir: 'asc' }];
  if (cur.some((s) => s.key === key)) return cur.map((s) => (s.key === key ? flip(s) : s));
  return [...cur, { key, dir: 'asc' as SortDir }].slice(-MAX_SORTS);
}

/** A saved sort, from this version (a list) or the one before (a single column). */
export function readSorts(raw: unknown): RouteSort[] | null {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const ok = list.filter((v): v is RouteSort => !!v && typeof v === 'object'
    && COLUMNS.includes((v as RouteSort).key) && ((v as RouteSort).dir === 'asc' || (v as RouteSort).dir === 'desc'));
  const unique = ok.filter((v, i) => ok.findIndex((w) => w.key === v.key) === i).slice(0, MAX_SORTS);
  return unique.length ? unique : null;
}

/** The sort for one table, remembered in this browser under `storageKey`. */
export function useRouteSort(storageKey: string): [RouteSort[], (key: RouteColumn, add?: boolean) => void] {
  const [sorts, setSorts] = useState<RouteSort[]>(() => {
    try {
      const v = readSorts(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
      if (v) return v;
    } catch { /* nothing saved */ }
    return [{ key: 'dst', dir: 'asc' }];
  });
  const click = (key: RouteColumn, add = false) => setSorts((cur) => {
    const next = nextSorts(cur, key, add);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  return [sorts, click];
}
