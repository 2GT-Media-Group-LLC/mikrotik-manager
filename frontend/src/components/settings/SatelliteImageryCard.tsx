import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsApi, type SatelliteSetting } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { docsUrl } from '../../version';

const PROVIDERS: { value: SatelliteSetting['provider']; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'mapbox', label: 'Mapbox' },
  { value: 'maptiler', label: 'MapTiler' },
];

/**
 * Satellite Imagery (Settings → General, admins): the provider and key that
 * satellite floor plans draw with. The browser loads the tiles straight from
 * the provider, as their terms require, so the key goes to every browser that
 * shows a satellite floor: use one restricted to this site's address.
 */
export default function SatelliteImageryCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: () => settingsApi.get().then((r) => r.data) });
  const saved = (settings?.['satellite_imagery'] ?? { provider: 'none' }) as SatelliteSetting;
  const [form, setForm] = useState<SatelliteSetting>(saved);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const savedJson = JSON.stringify(saved);
  // The form follows what's saved when that changes (loaded, or saved elsewhere).
  const [base, setBase] = useState(savedJson);
  if (base !== savedJson) { setBase(savedJson); setForm(JSON.parse(savedJson) as SatelliteSetting); }

  const save = useMutation({
    mutationFn: (value: SatelliteSetting) => settingsApi.update({ satellite_imagery: value }),
    onSuccess: () => {
      setMessage({ ok: true, text: 'Saved.' });
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['floor-plans'] });
    },
    onError: (e) => setMessage({ ok: false, text: apiErrorMessage(e, 'Not saved.') }),
  });
  const set = (patch: Partial<SatelliteSetting>) => { setForm((f) => ({ ...f, ...patch })); setMessage(null); };
  const p = form.provider;

  return (
    <section className="settings-section space-y-3">
      <div>
        <h3 className="font-semibold text-ink">Satellite Imagery</h3>
        <p className="text-sm text-ink-3">
          For satellite floor plans (Sites → Floor plans). OpenStreetMap has no satellite imagery, so this uses a provider you
          have a key for. Browsers load the tiles straight from the provider, so the key reaches everyone who opens a satellite
          floor: restrict it to this site&apos;s web address in the provider&apos;s dashboard.{' '}
          <a href={docsUrl('sites/#satellite-imagery')} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">More</a>
        </p>
      </div>
      <form className="space-y-3 max-w-xl" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
        <div className="flex flex-wrap gap-3 items-end">
          <div>
            <label className="label" htmlFor="sat-provider">Provider</label>
            <select id="sat-provider" className="input w-auto" value={p} disabled={!canEdit} onChange={(e) => set({ provider: e.target.value as SatelliteSetting['provider'] })}>
              {PROVIDERS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          {p !== 'none' && (
            <div className="flex-1 min-w-[16rem]">
              <label className="label" htmlFor="sat-key">{p === 'mapbox' ? 'Public access token' : 'API key'}</label>
              <input id="sat-key" className="input font-mono text-xs" value={form.key ?? ''} disabled={!canEdit} autoComplete="off" spellCheck={false}
                placeholder={p === 'mapbox' ? 'pk.…' : ''} onChange={(e) => set({ key: e.target.value })} />
            </div>
          )}
        </div>
        {canEdit && (
          <div className="flex items-center gap-3">
            <button type="submit" className="btn-primary text-sm" disabled={save.isPending || JSON.stringify(form) === savedJson}>
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
            {message && <span className={message.ok ? 'text-sm text-green-600 dark:text-green-400' : 'text-sm text-red-600 dark:text-red-400'}>{message.text}</span>}
          </div>
        )}
      </form>
    </section>
  );
}
