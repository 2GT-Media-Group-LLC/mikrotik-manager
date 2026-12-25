import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Globe2, Loader2, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { geoListsApi, devicesApi, type GeoList, type GeoListDevice, type GeoListInput } from '../services/api';
import { useCanWrite } from '../hooks/useCanWrite';
import { useSiteStore } from '../store/siteStore';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { apiErrorMessage } from '../utils/apiError';
import DevicePicker from '../components/devices/DevicePicker';
import { formatBytes } from '../utils/formatBytes';

/**
 * Country and AS address lists (#594): a RouterOS address-list MikroTik
 * Manager fills from its IP-to-ASN database on the chosen routers, for
 * firewall rules to use. Written in the background, kept current weekly.
 */

const regionName = (() => {
  try { const n = new Intl.DisplayNames(['en'], { type: 'region' }); return (c: string) => n.of(c) ?? c; } catch { return (c: string) => c; }
})();

const FAMILY_LABEL = { ipv4: 'IPv4', ipv6: 'IPv6', both: 'IPv4 and IPv6' } as const;

/** Being taken off, but the last try failed: tried again every few minutes. */
const waitsToGo = (g: GeoListDevice) => g.state === 'removing' && !!g.error;

function DeviceStatus({ g }: { g: GeoListDevice }) {
  const { formatDateTime } = useDateTimeFormat();
  if (waitsToGo(g)) {
    return (
      <span className="text-xs text-amber-700 dark:text-amber-400" title={g.error ?? undefined}>
        {g.device_status === 'online'
          ? `Not removed yet, trying again every few minutes. ${g.error}`
          : 'Will be removed when it\u2019s back online'}
      </span>
    );
  }
  if (g.state === 'running' || g.state === 'removing') {
    return (
      <span className="text-xs text-blue-600 inline-flex items-center gap-1">
        <Loader2 className="w-3 h-3 animate-spin" />
        {g.state === 'removing' ? 'Removing' : 'Writing'}{g.total ? ` ${g.progress ?? 0} of ${g.total}` : '…'}
      </span>
    );
  }
  if (g.state === 'failed') return <span className="text-xs text-red-600 dark:text-red-400">{g.error ?? 'Failed'}</span>;
  if (g.state === 'pending') return <span className="text-xs text-ink-3">Waiting</span>;
  return (
    <span className="text-xs text-green-700 dark:text-green-400 inline-flex items-center gap-1" title={g.synced_at ? `Synced ${formatDateTime(g.synced_at)}` : undefined}>
      <Check className="w-3 h-3" />{g.entries ?? 0} entries{g.synced_at ? `, ${formatDateTime(g.synced_at)}` : ''}
    </span>
  );
}

function ListModal({ list, devices, onClose }: { list: GeoList | null; devices: number[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<GeoListInput>(() => list
    ? { name: list.name, kind: list.kind, codes: list.codes, family: list.family, device_ids: devices, notes: list.notes ?? '' }
    : { name: '', kind: 'country', codes: [], family: 'ipv4', device_ids: [], notes: '' });
  const [search, setSearch] = useState('');
  const [asnText, setAsnText] = useState(list?.kind === 'asn' ? list.codes.map((c) => `AS${c}`).join(' ') : '');
  const set = <K extends keyof GeoListInput>(k: K, v: GeoListInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { data: countries } = useQuery({ queryKey: ['geo-lists', 'countries'], queryFn: () => geoListsApi.countries().then((r) => r.data), staleTime: 3_600_000 });
  const { data: allDevices = [] } = useQuery({ queryKey: ['devices'], queryFn: () => devicesApi.list().then((r) => r.data) });
  const { data: networks = [] } = useQuery({
    queryKey: ['geo-lists', 'asn', search],
    queryFn: () => geoListsApi.asn(search).then((r) => r.data.networks),
    enabled: form.kind === 'asn' && search.trim().length >= 2,
  });
  const codes = form.kind === 'asn'
    ? asnText.split(/[\s,;]+/).map((x) => x.replace(/^as/i, '')).filter((x) => /^\d+$/.test(x))
    : form.codes;
  const preview = useQuery({
    queryKey: ['geo-lists', 'preview', form.kind, codes.join(','), form.family],
    queryFn: () => geoListsApi.preview(form.kind, codes, form.family).then((r) => r.data),
    enabled: codes.length > 0,
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, codes };
      return list ? geoListsApi.update(list.id, body) : geoListsApi.create(body);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['geo-lists'] }); onClose(); },
  });
  const shown = (countries?.countries ?? []).filter((c) => {
    const q = search.trim().toLowerCase();
    return !q || c.code.toLowerCase() === q || regionName(c.code).toLowerCase().includes(q);
  });
  const toggle = (code: string) => set('codes', form.codes.includes(code) ? form.codes.filter((c) => c !== code) : [...form.codes, code].sort());
  const total = preview.data ? (form.family !== 'ipv6' ? preview.data.v4 : 0) + (form.family !== 'ipv4' ? preview.data.v6 : 0) : 0;

  return (
    <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="card w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 className="text-lg font-semibold text-ink">{list ? `Edit ${list.name}` : 'New Address List'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 rounded text-ink-3"><X className="w-5 h-5" /></button>
        </div>
        <form className="p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="geo-name">List name on the router</label>
              <input id="geo-name" className="input font-mono" value={form.name} disabled={!!list} placeholder="geo-allow"
                onChange={(e) => set('name', e.target.value)} required maxLength={63} />
            </div>
            <div>
              <label className="label" htmlFor="geo-family">Addresses</label>
              <select id="geo-family" className="input" value={form.family} onChange={(e) => set('family', e.target.value as GeoListInput['family'])}>
                <option value="ipv4">IPv4</option><option value="ipv6">IPv6</option><option value="both">IPv4 and IPv6</option>
              </select>
            </div>
          </div>
          <div className="inline-flex bg-[var(--surface-2)] p-1 rounded-lg" role="radiogroup" aria-label="From">
            {(['country', 'asn'] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={form.kind === k} onClick={() => { set('kind', k); setSearch(''); }}
                className={`px-3 py-1 text-sm rounded-md ${form.kind === k ? 'bg-[var(--surface)] shadow-sm text-ink font-medium' : 'text-ink-3'}`}>
                {k === 'country' ? 'Countries' : 'Networks (AS numbers)'}
              </button>
            ))}
          </div>

          {form.kind === 'country' ? (
            <div className="space-y-2">
              <input className="input" placeholder="Find a country" aria-label="Find a country" value={search} onChange={(e) => setSearch(e.target.value)} />
              {form.codes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {form.codes.map((c) => (
                    <button key={c} type="button" onClick={() => toggle(c)} className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300 inline-flex items-center gap-1">
                      {regionName(c)} ({c}) <X className="w-3 h-3" />
                    </button>
                  ))}
                </div>
              )}
              <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--line)] divide-y divide-[var(--line)]">
                {!countries?.loaded && <p className="p-3 text-sm text-ink-3">The IP-to-ASN database isn&rsquo;t loaded yet.</p>}
                {shown.map((c) => (
                  <label key={c.code} className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer hover:bg-[var(--surface-2)]">
                    <input type="checkbox" checked={form.codes.includes(c.code)} onChange={() => toggle(c.code)} />
                    <span className="flex-1">{regionName(c.code)}</span><span className="font-mono text-xs text-ink-3">{c.code}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="label" htmlFor="geo-asn">AS numbers</label>
              <input id="geo-asn" className="input font-mono" placeholder="AS13335 AS15169" value={asnText} onChange={(e) => setAsnText(e.target.value)} />
              <input className="input" placeholder="Look up a network by name or number" aria-label="Look up a network" value={search} onChange={(e) => setSearch(e.target.value)} />
              {networks.length > 0 && (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-[var(--line)] divide-y divide-[var(--line)]">
                  {networks.map((n) => (
                    <button key={n.asn} type="button" className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-start hover:bg-[var(--surface-2)]"
                      onClick={() => { if (!codes.includes(String(n.asn))) setAsnText((t) => `${t.trim()} AS${n.asn}`.trim()); }}>
                      <span className="font-mono text-xs w-20">AS{n.asn}</span><span className="flex-1 truncate">{n.org}</span><span className="text-xs text-ink-3">{n.country}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {codes.length > 0 && (
            <p className="text-sm text-ink-2">
              {preview.isLoading ? 'Counting…' : preview.data ? (
                <>
                  <span className="font-medium">{total.toLocaleString()} entries</span>
                  {form.family === 'both' && ` (${preview.data.v4.toLocaleString()} IPv4, ${preview.data.v6.toLocaleString()} IPv6)`}
                  <span className="block text-xs text-ink-3 mt-1">Takes about {formatBytes(preview.data.storage_bytes)} of storage on each router. One without room for it is left as it is, and says so.</span>
                  {total > 20_000 && <span className="block text-xs text-amber-700 dark:text-amber-400 mt-1">A big list: the first write takes a while (about a minute per 3,000 entries) and uses router memory. Fine on a CCR or RB5009; think twice on a small router.</span>}
                </>
              ) : preview.error ? apiErrorMessage(preview.error) : null}
            </p>
          )}

          <div>
            <label className="label">Devices</label>
            <DevicePicker devices={allDevices} selected={form.device_ids} onChange={(ids) => set('device_ids', ids)} maxHeight="max-h-48" />
          </div>
          <div>
            <label className="label" htmlFor="geo-notes">Notes</label>
            <textarea id="geo-notes" className="input" rows={2} value={form.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
            <p className="text-xs text-ink-3 mt-1">
              The first line is also each entry&rsquo;s comment on the router, as <span className="font-mono">mtm-geo: {(form.notes ?? '').split('\n')[0].trim() || 'your notes'}</span>.
            </p>
          </div>
          {save.error && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(save.error)}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={save.isPending || !codes.length || !form.name.trim()}>
              {save.isPending && <Loader2 className="w-4 h-4 animate-spin inline mr-1" />}{list ? 'Save and Sync' : 'Create and Sync'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function GeoListsPage() {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<GeoList | 'new' | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['geo-lists'],
    queryFn: () => geoListsApi.list().then((r) => r.data),
  });
  // Poll while something is being written, slowly while a removal waits for its router.
  const pollMs = useMemo(() => {
    const devs = data?.devices ?? [];
    if (devs.some((g) => (g.state === 'running' || g.state === 'removing' || g.state === 'pending') && !waitsToGo(g))) return 3000;
    return devs.some(waitsToGo) || (data?.lists ?? []).some((l) => l.deleting) ? 30_000 : 0;
  }, [data]);
  useEffect(() => {
    if (!pollMs) return;
    const t = window.setInterval(() => { void qc.invalidateQueries({ queryKey: ['geo-lists'] }); }, pollMs);
    return () => window.clearInterval(t);
  }, [pollMs, qc]);
  const sync = useMutation({ mutationFn: (a: { id: number; device?: number }) => geoListsApi.sync(a.id, a.device), onSuccess: () => qc.invalidateQueries({ queryKey: ['geo-lists'] }) });
  // With one site picked, a delete takes the list off that site's routers only (#639): say so.
  const [notice, setNotice] = useState<string | null>(null);
  const oneSite = useSiteStore((st) => st.currentSiteId) != null;
  const remove = useMutation({
    mutationFn: (id: number) => geoListsApi.remove(id),
    onSuccess: (r) => {
      const body = r.data as { partial?: boolean; message?: string } | undefined;
      setNotice(body?.partial && body.message ? body.message : null);
      void qc.invalidateQueries({ queryKey: ['geo-lists'] });
    },
  });
  const lists = data?.lists ?? [];
  const devicesOf = (id: number) => (data?.devices ?? []).filter((g) => g.list_id === id);

  return (
    <div className="space-y-6">
      {notice && (
        <div className="card p-3 text-sm flex items-start gap-2 text-gray-700 dark:text-slate-300">
          <span className="flex-1">{notice}</span>
          <button type="button" className="text-gray-400 hover:text-gray-600" aria-label="Dismiss" onClick={() => setNotice(null)}><X className="w-4 h-4" /></button>
        </div>
      )}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><Globe2 className="w-6 h-6" />Country &amp; AS Lists</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
            Address lists on your routers with every range of the countries or networks you choose, for firewall rules:
            allow a port only from your own country, or drop traffic from networks you never want to hear from. Kept current
            as the IP-to-ASN database is refreshed each week.
          </p>
          <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
            A country here is the one a network is registered in, not where each address is used: close for most, not exact.
            The lists only hold addresses; add the firewall rule that uses one yourself.
          </p>
        </div>
        {canWrite && <button type="button" className="btn-primary flex items-center gap-1.5" onClick={() => setEditing('new')}><Plus className="w-4 h-4" /> New List</button>}
      </div>

      {data && !data.asn.loaded && (
        <p className="text-sm text-amber-700 dark:text-amber-400 flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />The IP-to-ASN database isn&rsquo;t loaded, so lists can&rsquo;t be written yet.</p>
      )}
      {isLoading && <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(error)}</p>}
      {!isLoading && !lists.length && <div className="card p-6 text-sm text-ink-3">No lists yet.</div>}

      <div className="space-y-3">
        {lists.map((l) => (
          <div key={l.id} className="card p-4 space-y-3">
            <div className="flex items-start gap-3 flex-wrap">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-semibold text-ink">{l.name}</span>
                  <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3">{FAMILY_LABEL[l.family]}</span>
                  {l.deleting && <span className="text-xs text-amber-700 dark:text-amber-400">Being deleted</span>}
                </div>
                <div className="text-sm text-ink-2 mt-1">
                  {l.kind === 'country' ? l.codes.map((c) => `${regionName(c)} (${c})`).join(', ') : l.codes.map((c) => `AS${c}`).join(', ')}
                </div>
                {l.notes && <p className="text-xs text-ink-3 mt-1">{l.notes}</p>}
              </div>
              {canWrite && !l.deleting && (
                <div className="flex items-center gap-2">
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => sync.mutate({ id: l.id })}><RefreshCw className="w-3.5 h-3.5" />Sync Now</button>
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => setEditing(l)}><Pencil className="w-3.5 h-3.5" />Edit</button>
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1 text-red-600"
                    onClick={() => {
                      const ask = oneSite
                        ? `Take ${l.name} off this site's routers? Its entries are removed from them; it stays on routers in other sites, if it has any.`
                        : `Delete ${l.name}? Its entries are taken off every router first.`;
                      if (confirm(ask)) remove.mutate(l.id);
                    }}>
                    <Trash2 className="w-3.5 h-3.5" />Delete
                  </button>
                </div>
              )}
            </div>
            <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)]">
              {devicesOf(l.id).length === 0 && <p className="p-3 text-xs text-ink-3">On no routers here.</p>}
              {devicesOf(l.id).map((g) => (
                <div key={g.device_id} className="flex items-center gap-3 px-3 py-2">
                  <span className="text-sm text-ink flex-1">{g.device_name}</span>
                  <DeviceStatus g={g} />
                  {canWrite && (g.state === 'failed' || waitsToGo(g)) && (
                    <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => sync.mutate({ id: l.id, device: g.device_id })}>Try again</button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {editing && (
        <ListModal list={editing === 'new' ? null : editing}
          devices={editing === 'new' ? [] : devicesOf(editing.id).filter((g) => g.state !== 'removing').map((g) => g.device_id)}
          onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
