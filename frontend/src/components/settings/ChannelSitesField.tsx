import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sitesApi } from '../../services/api';

/**
 * Which sites an alert channel hears about (Discussion #589): every alert, or
 * only some sites' alerts, so a branch's team can have its own chat on the
 * same bot. Hidden on a one-site install, where there's nothing to choose.
 */
export default function ChannelSitesField({ value, onChange }: {
  value: number[] | null;
  onChange: (ids: number[] | null) => void;
}) {
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 300_000 });
  const [filter, setFilter] = useState('');
  // Kept while the list is open, so unticking the last site doesn't flip it back to every alert.
  const [limited, setLimited] = useState(!!value?.length);
  if (sites.length < 2 && !value?.length) return null;

  const chosen = new Set(value ?? []);
  const q = filter.trim().toLowerCase();
  const shown = sites.filter((s) => !q || s.name.toLowerCase().includes(q));
  const toggle = (id: number) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id); else next.add(id);
    onChange(next.size ? [...next] : []);
  };

  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1">Sites</label>
      <div className="flex gap-4 text-sm text-gray-700 dark:text-slate-300">
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={!limited} onChange={() => { setLimited(false); onChange(null); }} />
          Every alert
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={limited} onChange={() => { setLimited(true); onChange(value ?? []); }} />
          Only these sites
        </label>
      </div>
      {limited && (
        <div className="mt-2 rounded-lg border border-gray-200 dark:border-slate-700">
          {sites.length > 8 && (
            <input className="input w-full border-0 border-b rounded-none text-xs" placeholder="Find a site"
              aria-label="Find a site" value={filter} onChange={(e) => setFilter(e.target.value)} />
          )}
          <div className="max-h-40 overflow-y-auto p-2 space-y-1">
            {shown.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
                <input type="checkbox" checked={chosen.has(s.id)} onChange={() => toggle(s.id)} />
                {s.name}
              </label>
            ))}
            {shown.length === 0 && <p className="text-xs text-gray-400 dark:text-slate-500">Nothing matches.</p>}
          </div>
        </div>
      )}
      <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
        {limited
          ? chosen.size === 0
            ? 'Tick at least one site.'
            : "This channel gets the alerts of these sites' devices, and when one of these sites goes quiet or comes back. Alerts about the manager itself (platform backups, scheduled commands, CVEs) go only to channels set to every alert."
          : 'This channel gets every alert, from every site.'}
      </p>
    </div>
  );
}
