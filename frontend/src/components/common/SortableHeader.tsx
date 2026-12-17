import clsx from 'clsx';
import { ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react';

export type SortDir = 'asc' | 'desc';

/** A clickable column header with the sort direction arrow, as on Devices. */
export default function SortableHeader({
  label,
  active,
  dir,
  onClick,
  align = 'left',
  order,
  title,
}: {
  label: string;
  active: boolean;
  dir: SortDir;
  /** Gets the click, so a header can tell a Shift-click. */
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  align?: 'left' | 'center' | 'right';
  /** Sorted on several columns: this one's place, shown next to the arrow. */
  order?: number;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      // Shift-click would otherwise select the header text.
      onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
      className={clsx(
        'inline-flex items-center gap-1.5 text-inherit transition-colors',
        align === 'center' && 'justify-center',
        align === 'right' && 'justify-end'
      )}
      style={{ color: 'inherit' }}
      onMouseEnter={e => (e.currentTarget.style.color = 'var(--ink)')}
      onMouseLeave={e => (e.currentTarget.style.color = 'inherit')}
      title={title ?? `Sort by ${label}`}
    >
      <span>{label}</span>
      {active ? (dir === 'asc' ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />) : (
        <ArrowUpDown className="w-3.5 h-3.5 opacity-50" />
      )}
      {active && order !== undefined && <span className="text-[10px] tabular-nums opacity-70">{order}</span>}
    </button>
  );
}
