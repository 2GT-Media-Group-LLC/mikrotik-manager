/**
 * Sorting a device's route tables by a column, as in Winbox (#638), with the
 * choice remembered in this browser per table.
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

export function compareRoutes(a: RouteKeys, b: RouteKeys, s: RouteSort): number {
  let c: number;
  switch (s.key) {
    case 'distance': c = (Number(a.distance) || 0) - (Number(b.distance) || 0); break;
    case 'status': c = Number(b.active) - Number(a.active); break;
    default: c = compareText(a[s.key], b[s.key]);
  }
  // Ties keep destination order.
  if (c === 0 && s.key !== 'dst') c = compareText(a.dst, b.dst);
  return s.dir === 'asc' ? c : -c;
}

export function sortRoutes<T>(rows: T[], keys: (r: T) => RouteKeys, s: RouteSort): T[] {
  return [...rows].sort((x, y) => compareRoutes(keys(x), keys(y), s));
}

/** The sort for one table, remembered in this browser under `storageKey`. */
export function useRouteSort(storageKey: string): [RouteSort, (key: RouteColumn) => void] {
  const [sort, setSort] = useState<RouteSort>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as RouteSort | null;
      if (v && COLUMNS.includes(v.key) && (v.dir === 'asc' || v.dir === 'desc')) return v;
    } catch { /* nothing saved */ }
    return { key: 'dst', dir: 'asc' };
  });
  const flip = (key: RouteColumn) => setSort((cur) => {
    const next: RouteSort = cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' };
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  return [sort, flip];
}
