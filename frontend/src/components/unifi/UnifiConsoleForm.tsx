import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, X, FlaskConical } from 'lucide-react';
import { unifiApi, type UnifiConsoleInput, type UnifiConsoleView } from '../../services/api';
import { useSiteStore, type Site } from '../../store/siteStore';
import { apiErrorMessage } from '../../utils/apiError';

/** A key as the console makes them: letters, digits and a few marks, no spaces (as the server checks). */
const KEY = /^[A-Za-z0-9_\-.]{16,128}$/;

/** The console's address as the server compares it: https, host and port. */
function originOf(v: string): string {
  try { return new URL(/^[a-z]+:\/\//i.test(v.trim()) ? v.trim() : `https://${v.trim()}`).host.toLowerCase(); } catch { return v.trim().toLowerCase(); }
}
/** An address the server will take: a host, maybe https:// and a port, nothing after. */
const ADDRESS = /^(https:\/\/)?(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?\/?$/;

/**
 * Add or change a UniFi console (1.2): its address, an API key made on the
 * console, and which of its sites. The key is write-only: once saved, a blank
 * field keeps it.
 */
export default function UnifiConsoleForm({ sites, stored, onDone, onCancel }: {
  sites: Site[];
  stored?: UnifiConsoleView | null;
  onDone: (created?: UnifiConsoleView) => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const current = useSiteStore((x) => x.currentSiteId);
  const [form, setForm] = useState<UnifiConsoleInput>(() => stored
    ? { site_id: stored.site_id, name: stored.name ?? '', url: stored.url, tls_verify: stored.tls_verify, enabled: stored.enabled }
    : { site_id: sites.length === 1 ? sites[0].id : sites.some((s) => s.id === current) ? current! : 0, name: '', url: '', key: '', tls_verify: false, enabled: true });
  const [consoleSites, setConsoleSites] = useState<{ id: string; name: string }[] | null>(null);
  const [tested, setTested] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const set = (patch: Partial<UnifiConsoleInput>) => { setForm((f) => ({ ...f, ...patch })); setTested(null); };

  const url = (form.url ?? '').trim();
  const key = (form.key ?? '').trim();
  const urlError = url && !ADDRESS.test(url) ? (/^http:\/\//i.test(url) ? 'The console answers on https.' : 'Just the address, like 192.168.1.1 or https://unifi.lan.') : '';
  // A saved key is only kept for the address it was saved for (as the server checks).
  const moved = !!stored && !!url && (originOf(url) !== originOf(stored.url) || (stored.tls_verify && !form.tls_verify));
  const keyError = key && !KEY.test(key) ? 'That doesn\'t look like a UniFi API key: copy it from the console again.'
    : !key && moved ? 'The address or certificate check changed, so enter the API key again.' : '';
  const canTest = (form.site_id ?? 0) > 0 && !!url && !urlError && !keyError && (!!key || !!stored);
  const canSubmit = canTest && (!consoleSites || consoleSites.length <= 1 || !!form.unifi_site_id || !!stored);

  const payload = (): UnifiConsoleInput => {
    const out: UnifiConsoleInput = { ...form, url, ...(stored ? { id: stored.id } : {}) };
    if (!key) delete out.key; else out.key = key;
    return out;
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(null); }
  };
  const doTest = () => run('test', async () => {
    const r = (await unifiApi.test(payload())).data;
    setConsoleSites(r.sites);
    if (r.sites.length === 1) setForm((f) => ({ ...f, unifi_site_id: r.sites[0].id }));
    setTested(`It answered: UniFi Network ${r.version ?? '(version unknown)'}, ${r.sites.length} site${r.sites.length === 1 ? '' : 's'}.`);
  });
  const save = () => run('save', async () => {
    let created: UnifiConsoleView | undefined;
    if (stored) await unifiApi.update(stored.id, payload());
    else {
      try {
        created = (await unifiApi.create(payload())).data;
      } catch (e) {
        // A console with several sites: which one (the server lists them).
        const sitesOffered = (e as { response?: { data?: { sites?: { id: string; name: string }[] } } }).response?.data?.sites;
        if (sitesOffered?.length) setConsoleSites(sitesOffered);
        throw e;
      }
    }
    for (const k of ['unifi-consoles', 'unifi-devices', 'unifi-console', 'topology', 'clients']) qc.invalidateQueries({ queryKey: [k] });
    onDone(created);
  });
  const label = 'text-xs text-gray-600 dark:text-slate-300';

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className={label}>Site
          <select className="input mt-0.5" value={form.site_id ?? 0} onChange={(e) => set({ site_id: Number(e.target.value) })}>
            <option value={0}>Pick a site</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className={label}>Name (optional)
          <input className="input mt-0.5" value={form.name ?? ''} maxLength={100} onChange={(e) => set({ name: e.target.value })} placeholder="Office UniFi" />
        </label>
        <label className={label}>Console address
          <input className="input mt-0.5 font-mono" value={form.url ?? ''} onChange={(e) => { set({ url: e.target.value }); setConsoleSites(null); }}
            placeholder="192.168.1.1" aria-invalid={!!urlError} />
          {urlError && <span className="mt-0.5 block text-[11px] text-red-600 dark:text-red-400">{urlError}</span>}
        </label>
        <label className={label}>API key
          <input className="input mt-0.5 font-mono" type="password" autoComplete="new-password" value={form.key ?? ''}
            onChange={(e) => { set({ key: e.target.value }); setConsoleSites(null); }}
            placeholder={stored ? 'Set (leave blank to keep)' : ''} aria-invalid={!!keyError} />
          {keyError && <span className="mt-0.5 block text-[11px] text-red-600 dark:text-red-400">{keyError}</span>}
        </label>
      </div>
      <p className="text-xs text-ink-3">
        Make the key on the console: in UniFi Network, <span className="text-ink-2">Settings → Control Plane → Integrations → Create API Key</span>.
        A key made by a View Only admin can read everything but can’t restart devices or power-cycle ports. A key from unifi.ui.com won’t work here.
      </p>
      {consoleSites && consoleSites.length > 1 && !stored && (
        <label className={label}>Which of the console’s sites
          <select className="input mt-0.5" value={form.unifi_site_id ?? ''} onChange={(e) => setForm((f) => ({ ...f, unifi_site_id: e.target.value }))}>
            <option value="">Pick one</option>
            {consoleSites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <span className="mt-0.5 block text-[11px] text-ink-3">Add the console once for each of its sites you want.</span>
        </label>
      )}
      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
        <input type="checkbox" checked={!!form.tls_verify} onChange={(e) => set({ tls_verify: e.target.checked })} />
        <span>Check the certificate <span className="text-xs text-ink-3">(only if you’ve given the console one this server trusts)</span></span>
      </label>
      {stored && (
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
          <input type="checkbox" checked={form.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} /> Read it every minute
        </label>
      )}
      {tested && <p className="text-xs text-green-700 dark:text-green-400">{tested}</p>}
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={onCancel}><X className="w-3.5 h-3.5" /> Cancel</button>
        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!canTest || !!busy} onClick={() => void doTest()}>
          <FlaskConical className={busy === 'test' ? 'w-3.5 h-3.5 animate-pulse' : 'w-3.5 h-3.5'} /> {busy === 'test' ? 'Testing…' : 'Test'}
        </button>
        <button type="button" className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={!canSubmit || !!busy} onClick={() => void save()}>
          <Check className="w-3.5 h-3.5" /> {busy === 'save' ? (stored ? 'Saving…' : 'Adding and reading…') : stored ? 'Save' : 'Add'}
        </button>
      </div>
    </div>
  );
}
