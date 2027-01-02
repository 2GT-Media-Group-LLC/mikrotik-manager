import SortableHeader from './SortableHeader';
import type { Sort } from '../../utils/ipamSort';

/** A table's column header that sorts by it. */
export default function SortHeaderCell<C extends string>({ label, column, sort, onSort, align = 'left' }: {
  label: string; column: C; sort: Sort<C> | null; onSort: (by: C) => void; align?: 'left' | 'right';
}) {
  const active = sort?.by === column;
  return (
    <th className={`table-header px-4 py-2.5${align === 'right' ? ' !text-right' : ''}`} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <SortableHeader label={label} active={active} dir={sort?.dir ?? 'asc'} onClick={() => onSort(column)} align={align} />
    </th>
  );
}
