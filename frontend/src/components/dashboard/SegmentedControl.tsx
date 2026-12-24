/** A row of buttons of which one is on: a view, a time range. */
export default function SegmentedControl<T extends string>({ label, options, value, onChange }: {
  label: string; options: { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-lg bg-surface-3 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`min-h-7 rounded-md [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 px-2.5 text-xs font-medium transition-colors ${
            o.value === value ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
