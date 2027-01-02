import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import clsx from 'clsx';
import { PICKER_RENDER_LIMIT } from '../../utils/searchPicker';

interface Props<T> {
  rows: T[];
  keyOf: (row: T) => string | number;
  /** The rows matching what was typed (utils/searchPicker); called with '' for all of them. */
  filter: (rows: T[], text: string) => T[];
  /** A row's name, and the smaller text after it. */
  label: (row: T) => { main: string; sub?: string };
  /** Whether a row (null: the "nothing" choice) is chosen now. */
  isSelected: (row: T | null) => boolean;
  /** A row was picked; with `multiple`, picked again to take it off. */
  onChoose: (row: T | null) => void;
  /** Keep the list open and mark what's chosen, to pick several. */
  multiple?: boolean;
  /** Offer "nothing" as a choice with this label, at the top of the list. */
  emptyLabel?: string;
  /** Rows listed but not selectable, with the reason shown. */
  unavailable?: (row: T) => string | null | undefined;
  /** What the button says. */
  children: ReactNode;
  searchPlaceholder: string;
  searchLabel: string;
  /** What the list holds, for "No … matches". */
  noun: string;
  /** A line under the list, such as what was left out. */
  note?: ReactNode;
  /** 'filter': the small style of a filter bar. 'add': a small dashed "+ …" button. */
  variant?: 'input' | 'filter' | 'add';
  /** Width and layout classes for the button. */
  className?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  title?: string;
}

const BUTTON = {
  input: 'input flex items-center gap-2 text-left',
  filter: 'mono text-[11.5px] px-[8px] py-[4px] rounded-[5px] bg-transparent outline-none flex items-center gap-1.5 text-left max-w-[14rem] focus-visible:ring-2',
  add: 'text-[11px] bg-transparent border border-dashed border-gray-300 dark:border-slate-600 rounded px-1.5 py-0.5 text-gray-500 dark:text-slate-400 inline-flex items-center gap-1 outline-none focus-visible:ring-2',
} as const;

/**
 * A drop-down you can type into, for lists too long to scroll: DevicePicker
 * (#304) and InterfacePicker (#748) are built on it. Only the first rows are
 * drawn, so thousands stay quick.
 */
export default function SearchPicker<T>({
  rows, keyOf, filter, label, isSelected, onChoose, multiple, emptyLabel, unavailable, children,
  searchPlaceholder, searchLabel, noun, note, variant = 'input', className, disabled, id, 'aria-label': ariaLabel, title,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const matches = useMemo(() => (open ? filter(rows, text) : []), [open, filter, rows, text]);
  const shown = useMemo(() => matches.slice(0, PICKER_RENDER_LIMIT), [matches]);
  // The list as the keyboard walks it: the "nothing" choice first when offered and not filtering.
  const options: (T | null)[] = useMemo(
    () => (emptyLabel && !text.trim() ? [null, ...shown] : shown),
    [emptyLabel, text, shown],
  );

  const place = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(Math.max(r.width, 300), window.innerWidth - 16);
    const left = Math.min(r.left, window.innerWidth - width - 8);
    const up = window.innerHeight - r.bottom < 340 && r.top > window.innerHeight - r.bottom;
    setPos({ left: Math.max(8, left), top: up ? r.top - 4 : r.bottom + 4, width, up });
  };

  const openList = (initial = '') => {
    if (disabled) return;
    setText(initial);
    place();
    setOpen(true);
  };

  const close = (refocus = true) => {
    setOpen(false);
    setText('');
    if (refocus) buttonRef.current?.focus();
  };

  const choose = (row: T | null) => {
    if (row !== null && unavailable?.(row)) return;
    onChoose(row);
    if (!multiple) close();
  };

  // Start on the current choice, so Enter right away keeps it. Picking several, Enter would take it off: start at the top.
  useEffect(() => {
    if (!open) return;
    setActive(text.trim() || multiple ? 0 : Math.max(0, options.findIndex((o) => isSelected(o))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, text]);

  useLayoutEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      close(false);
    };
    // Scrolling the list itself doesn't move the button it hangs from.
    const onMove = (e: Event) => { if (!(e.target instanceof Node && panelRef.current?.contains(e.target))) place(); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(options.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'PageDown') { e.preventDefault(); setActive((a) => Math.min(options.length - 1, a + 10)); }
    else if (e.key === 'PageUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 10)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // With nothing matching there is no row to choose: not the same as choosing "nothing".
      const row = options.find((_, i) => i === active);
      if (row !== undefined) choose(row);
    }
    // Closes the list, not the dialog it sits in.
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopPropagation(); close(); }
    else if (e.key === 'Tab') close(false);
  };

  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel ?? title}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className={clsx(variant === 'add' ? BUTTON.add : variant === 'filter' ? BUTTON.filter : BUTTON.input, 'disabled:opacity-60', className)}
        style={variant === 'filter' ? { border: '1px solid var(--line)' } : undefined}
        onClick={() => (open ? close() : openList())}
        onKeyDown={(e) => {
          if (open) return;
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openList(); }
          // Typing on the closed picker starts a search with that letter.
          else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openList(e.key); }
        }}
      >
        {variant === 'add' ? <><Plus className="w-3 h-3" />{children}</> : (
          <>
            {children}
            <ChevronDown className={clsx(variant === 'filter' ? 'w-3 h-3' : 'w-4 h-4', 'flex-shrink-0 transition-transform', open && 'rotate-180')} style={{ color: 'var(--ink-4)' }} />
          </>
        )}
      </button>
      {open && pos && createPortal(
        <div
          ref={panelRef}
          // Rendered outside the page, but React still bubbles its events to
          // the picker's parents: a dialog that closes on a backdrop click
          // must not see a click on an option.
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-[1000] rounded-lg shadow-lg flex flex-col"
          style={{
            left: pos.left, width: pos.width,
            ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
            background: 'var(--surface)', border: '1px solid var(--line)', maxHeight: 340,
          }}
        >
          <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: '1px solid var(--line)' }}>
            <Search className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--ink-4)' }} />
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              placeholder={searchPlaceholder}
              className="flex-1 min-w-0 bg-transparent text-sm outline-none"
              style={{ color: 'var(--ink)' }}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={options.length ? `${listId}-${active}` : undefined}
              aria-label={searchLabel}
            />
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-multiselectable={multiple || undefined} className="overflow-y-auto py-1 text-sm">
            {options.map((row, i) => {
              const why = row !== null ? unavailable?.(row) : null;
              const l = row !== null ? label(row) : null;
              const isSel = isSelected(row);
              return (
                <li
                  key={row !== null ? keyOf(row) : 'none'}
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={isSel}
                  aria-disabled={!!why}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(row)}
                  className={clsx('px-3 py-1.5', why ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}
                  style={{ background: i === active ? 'var(--surface-3)' : undefined }}
                >
                  {l ? (
                    <div className="flex items-baseline gap-2 min-w-0">
                      {multiple && <Check className={clsx('w-3.5 h-3.5 flex-shrink-0 self-center', !isSel && 'invisible')} style={{ color: 'var(--info)' }} />}
                      <span className={clsx('truncate flex-shrink-0 max-w-[75%]', isSel && 'font-semibold')} style={{ color: 'var(--ink)' }} title={l.main}>{l.main}</span>
                      {(l.sub || why) && (
                        <span className="truncate min-w-0 text-xs" style={{ color: 'var(--ink-4)' }}>{why ?? l.sub}</span>
                      )}
                    </div>
                  ) : (
                    <span className={clsx(isSel && 'font-semibold')} style={{ color: 'var(--ink-2)' }}>{emptyLabel}</span>
                  )}
                </li>
              );
            })}
            {matches.length === 0 && (
              <li className="px-3 py-2 text-xs" style={{ color: 'var(--ink-4)' }}>{text.trim() ? `No ${noun} matches “${text.trim()}”.` : `No ${noun} to choose.`}</li>
            )}
            {matches.length > shown.length && (
              <li className="px-3 py-2 text-xs" style={{ color: 'var(--ink-4)' }}>
                {(matches.length - shown.length).toLocaleString()} more. Type to narrow the list.
              </li>
            )}
          </ul>
          {note && <div className="px-3 py-2 text-xs" style={{ borderTop: '1px solid var(--line)', color: 'var(--ink-3)' }}>{note}</div>}
        </div>,
        document.body,
      )}
    </>
  );
}
