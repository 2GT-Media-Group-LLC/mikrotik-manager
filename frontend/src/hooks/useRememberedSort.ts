import { useState } from 'react';
import { nextSort, type Sort } from '../utils/ipamSort';

/** What was saved, if it's still a sort of one of `columns`. */
export function savedSort<C extends string>(raw: string | null, columns: readonly C[]): Sort<C> | null {
  try {
    const s = JSON.parse(raw ?? 'null') as Partial<Sort<C>> | null;
    return s && columns.includes(s.by as C) && (s.dir === 'asc' || s.dir === 'desc') ? { by: s.by as C, dir: s.dir } : null;
  } catch { return null; }
}

/**
 * A table's sort, remembered in this browser. Null until a header is clicked:
 * the table's own order, or `start` when that is a column's. `descFirst`
 * columns sort the other way on the first click.
 */
export function useRememberedSort<C extends string>(table: string, columns: readonly C[], { start = null, descFirst }: { start?: Sort<C> | null; descFirst?: readonly C[] } = {}) {
  const key = `sort:${table}`;
  const [sort, setSort] = useState<Sort<C> | null>(() => {
    try { return savedSort(localStorage.getItem(key), columns) ?? start; } catch { return start; }
  });
  const sortBy = (by: C) => {
    const next = nextSort(sort, by, descFirst);
    setSort(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode */ }
  };
  return { sort, sortBy };
}
