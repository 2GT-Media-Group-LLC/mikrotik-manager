import { useState } from 'react';

/**
 * Which alert types a channel gets (Discussion #589): every alert, or only
 * some, so a customer's chat hears that a device went offline but not that its
 * configuration changed. Works with the Sites choice above it.
 */
export default function ChannelTypesField({ value, onChange, types }: {
  value: string[] | null;
  onChange: (types: string[] | null) => void;
  /** Every alert type, with its short name. */
  types: { type: string; label: string }[];
}) {
  // Kept while the list is open, so unticking the last type doesn't flip it back to every alert.
  const [limited, setLimited] = useState(!!value?.length);
  const chosen = new Set(value ?? []);
  const toggle = (t: string) => {
    const next = new Set(chosen);
    if (next.has(t)) next.delete(t); else next.add(t);
    onChange([...next]);
  };

  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1">Alert types</label>
      <div className="flex gap-4 text-sm text-gray-700 dark:text-slate-300">
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={!limited} onChange={() => { setLimited(false); onChange(null); }} />
          Every alert type
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={limited} onChange={() => { setLimited(true); onChange(value ?? []); }} />
          Only these
        </label>
      </div>
      {limited && (
        <div className="mt-2 rounded-lg border border-gray-200 dark:border-slate-700 max-h-48 overflow-y-auto p-2 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
          {types.map(({ type, label }) => (
            <label key={type} className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
              <input type="checkbox" checked={chosen.has(type)} onChange={() => toggle(type)} />
              {label}
            </label>
          ))}
        </div>
      )}
      <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
        {limited
          ? chosen.size === 0
            ? 'Tick at least one alert type.'
            : 'This channel gets only these alerts, and only while each is turned on under Alert rules.'
          : 'This channel gets every alert that is turned on.'}
      </p>
    </div>
  );
}
