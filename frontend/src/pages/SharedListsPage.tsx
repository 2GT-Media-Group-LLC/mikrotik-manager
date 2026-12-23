import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ListChecks, Loader2, Pencil, Plus, Power, RefreshCw, Trash2, X } from 'lucide-react';
import clsx from 'clsx';
import {
  devicesApi, sharedListsApi, type SharedList, type SharedListDevice, type SharedListEntry, type SharedListInput, type SharedListPlan,
} from '../services/api';
import { useCanWrite } from '../hooks/useCanWrite';
import { useSiteStore } from '../store/siteStore';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { apiErrorMessage } from '../utils/apiError';
import { fromRouter, mergeEntries, parsePasted, planText } from '../utils/sharedLists';
import DevicePicker from '../components/devices/DevicePicker';

/**
 * Shared address lists (#709): one address list, such as the trusted
 * management addresses, kept here and written to several routers.
 */

const FAMILY = { ipv4: 'IPv4', ipv6: 'IPv6' } as const;
const EMPTY: SharedListEntry = { address: '', comment: '', disabled: false };

function DeviceStatus({ s }: { s: SharedListDevice }) {
  const { formatDateTime } = useDateTimeFormat();
  if (s.state === 'running' || s.state === 'removing') {
    return <span className="text-xs text-blue-600 inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" />{s.state === 'removing' ? 'Removing' : 'Syncing'}</span>;
  }
  if (s.state === 'pending') return <span className="text-xs text-ink-3">{s.device_status === 'online' ? 'Waiting' : 'Waiting for the router to come online'}</span>;
  if (s.state === 'done' && !s.error) {
    return (
      <span className="text-xs text-green-700 dark:text-green-400 inline-flex items-center gap-1" title={s.checked_at ? `Last checked ${formatDateTime(s.checked_at)}` : undefined}>
        <Check className="w-3 h-3" />In sync{s.synced_at ? `, ${formatDateTime(s.synced_at)}` : ''}
        {!!s.others && <span className="text-ink-3">· {s.others} of its own</span>}
      </span>
    );
  }
  const amber = s.state === 'drifted' || s.state === 'done';
  return <span className={clsx('text-xs max-w-xl', amber ? 'text-amber-700 dark:text-amber-400' : 'text-red-600 dark:text-red-400')}>{s.error ?? 'Failed'}</span>;
}

function PlanRow({ p }: { p: SharedListPlan }) {
  const detail = ([['Add', p.add], ['Change', p.change], ['Remove', p.remove]] as const).filter(([, l]) => l.length);
  return (
    <div className="px-3 py-2 text-sm">
      <div className="flex items-center gap-3">
        <span className="flex-1 text-ink">{p.device_name}</span>
        <span className={clsx('text-xs', p.error ? 'text-red-600 dark:text-red-400' : 'text-ink-2')}>{p.error ? `Couldn't read it: ${p.error}` : planText(p)}</span>
      </div>
      {detail.map(([what, l]) => (
        <p key={what} className="text-xs text-ink-3 mt-0.5"><span className={what === 'Remove' ? 'text-red-600 dark:text-red-400' : ''}>{what}:</span> <span className="font-mono">{l.slice(0, 12).join(', ')}</span>{l.length > 12 && ` and ${l.length - 12} more`}</p>
      ))}
      {p.others.length > 0 && <p className="text-xs text-ink-3 mt-0.5">Left alone: {p.others.length} of its own.</p>}
      {p.blocked.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">Can&rsquo;t add {p.blocked.join(', ')}: already there as dynamic.</p>}
      {p.warning && <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5 flex gap-1"><AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />{p.warning} It&rsquo;s written, and the router puts itself back if MikroMan can&rsquo;t reach it afterwards.</p>}
      {p.lockout && <p className="text-xs text-red-600 dark:text-red-400 mt-0.5 flex gap-1"><AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />This router will be skipped, because it could cut MikroMan off. {p.lockout}</p>}
    </div>
  );
}

function ListModal({ list, devices, onClose }: { list: SharedList | null; devices: number[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<SharedListInput>(() => list
    ? { name: list.name, family: list.family, replace_others: list.replace_others, notes: list.notes ?? '', entries: list.entries, device_ids: devices }
    : { name: '', family: 'ipv4', replace_others: false, notes: '', entries: [{ ...EMPTY }], device_ids: [] });
  const [paste, setPaste] = useState<string | null>(null);
  const [source, setSource] = useState<{ device: number | null; list: string }>({ device: null, list: '' });
  const [removeEntries, setRemoveEntries] = useState(false);
  const set = <K extends keyof SharedListInput>(k: K, v: SharedListInput[K]) => { setForm((f) => ({ ...f, [k]: v })); preview.reset(); };
  const setEntry = (i: number, e: Partial<SharedListEntry>) => set('entries', form.entries.map((x, n) => (n === i ? { ...x, ...e } : x)));

  const { data: allDevices = [] } = useQuery({ queryKey: ['devices'], queryFn: () => devicesApi.list().then((r) => r.data) });
  const fromLists = useQuery({
    queryKey: ['address-lists', source.device, form.family, 'shared-source'],
    queryFn: () => devicesApi.getAddressLists(source.device!, form.family).then((r) => r.data as Record<string, string>[]),
    enabled: source.device != null, retry: false,
  });
  const sourceNames = [...new Set((fromLists.data ?? []).filter((r) => r.dynamic !== 'true').map((r) => r.list))].sort();

  const body = (): SharedListInput => ({
    ...form, name: form.name.trim(), entries: form.entries.filter((e) => e.address.trim()), ...(removeEntries ? { remove_entries: true } : {}),
  });
  const preview = useMutation({ mutationFn: () => sharedListsApi.preview(body(), list?.id).then((r) => r.data.devices) });
  const save = useMutation({
    mutationFn: () => (list ? sharedListsApi.update(list.id, body()) : sharedListsApi.create(body())),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['shared-lists'] }); onClose(); },
  });
  const takenOff = devices.filter((d) => !form.device_ids.includes(d)).length;
  const error = save.error ?? preview.error;
  const ready = !!form.name.trim();
  // With routers chosen, saving comes after seeing what it does to them.
  const mustPreview = form.device_ids.length > 0 && !preview.data;

  return (
    <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="card w-full max-w-3xl mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 className="text-lg font-semibold text-ink">{list ? `Edit ${list.name}` : 'New Shared List'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 rounded text-ink-3"><X className="w-5 h-5" /></button>
        </div>
        <form className="p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); if (mustPreview) preview.mutate(); else save.mutate(); }}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="sl-name">List name on the routers</label>
              <input id="sl-name" className="input font-mono" value={form.name} disabled={!!list} placeholder="Trusted_Management" maxLength={63} required onChange={(e) => set('name', e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="sl-family">Addresses</label>
              <select id="sl-family" className="input" value={form.family} disabled={!!list} onChange={(e) => set('family', e.target.value as SharedListInput['family'])}>
                <option value="ipv4">IPv4</option><option value="ipv6">IPv6</option>
              </select>
            </div>
          </div>

          {!list && (
            <div className="rounded-lg border border-[var(--line)] p-3 space-y-2">
              <p className="text-sm text-ink-2">Start from a list a router already has</p>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
                <select className="input" aria-label="Router to copy from" value={source.device ?? ''} onChange={(e) => setSource({ device: e.target.value ? Number(e.target.value) : null, list: '' })}>
                  <option value="">Choose a router</option>
                  {allDevices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                <select className="input" aria-label="List to copy" value={source.list} disabled={!sourceNames.length} onChange={(e) => setSource((s) => ({ ...s, list: e.target.value }))}>
                  <option value="">{fromLists.isFetching ? 'Reading…' : source.device == null || sourceNames.length ? 'Choose a list' : 'No lists there'}</option>
                  {sourceNames.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <button type="button" className="btn-secondary" disabled={!source.list}
                  onClick={() => {
                    const entries = mergeEntries(form.entries, fromRouter(fromLists.data ?? [], source.list));
                    setForm((f) => ({
                      ...f, name: f.name.trim() || source.list, entries,
                      device_ids: f.device_ids.includes(source.device!) ? f.device_ids : [...f.device_ids, source.device!],
                    }));
                    preview.reset();
                  }}>Copy</button>
              </div>
              {fromLists.error && <p className="text-xs text-red-600 dark:text-red-400">{apiErrorMessage(fromLists.error)}</p>}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="label mb-0">Entries ({form.entries.filter((e) => e.address.trim()).length})</span>
              <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => setPaste(paste == null ? '' : null)}>{paste == null ? 'Paste several' : 'Close'}</button>
            </div>
            {paste != null && (
              <div className="space-y-2">
                <textarea className="input font-mono text-xs" rows={5} aria-label="Entries to paste" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'192.0.2.10 Admin workstation\n198.51.100.0/24 Branch office'} />
                <div className="flex justify-end">
                  <button type="button" className="btn-secondary text-xs" disabled={!paste.trim()} onClick={() => { set('entries', mergeEntries(form.entries, parsePasted(paste))); setPaste(null); }}>Add These</button>
                </div>
              </div>
            )}
            <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
              {form.entries.map((e, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input className={clsx('input font-mono text-sm flex-1', e.disabled && 'line-through text-ink-3')} aria-label={`Address ${i + 1}`} value={e.address}
                    placeholder={form.family === 'ipv6' ? '2001:db8::/48' : '192.0.2.0/24, a range or a host name'} onChange={(ev) => setEntry(i, { address: ev.target.value })} />
                  <input className="input text-sm flex-1" aria-label={`Comment ${i + 1}`} value={e.comment} placeholder="comment (optional)" onChange={(ev) => setEntry(i, { comment: ev.target.value })} />
                  <button type="button" title={e.disabled ? 'Off: it stays in the list, disabled. Click to turn it on' : 'On. Click to turn it off'} aria-pressed={!e.disabled}
                    className={e.disabled ? 'text-ink-3' : 'text-green-600'} onClick={() => setEntry(i, { disabled: !e.disabled })}><Power className="w-4 h-4" /></button>
                  <button type="button" title="Remove this entry" className="text-ink-3 hover:text-red-500" onClick={() => set('entries', form.entries.filter((_, n) => n !== i))}><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
            <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => set('entries', [...form.entries, { ...EMPTY }])}><Plus className="w-3.5 h-3.5" />Add Entry</button>
          </div>

          <div>
            <label className="label">Devices</label>
            <DevicePicker devices={allDevices} selected={form.device_ids} onChange={(ids) => set('device_ids', ids)} maxHeight="max-h-48" />
            {takenOff > 0 && (
              <label className="flex items-start gap-2 text-sm text-ink-2 mt-2">
                <input type="checkbox" className="mt-1" checked={removeEntries} onChange={(e) => setRemoveEntries(e.target.checked)} />
                <span>Also remove the shared entries from the {takenOff === 1 ? 'router' : `${takenOff} routers`} you took off. Otherwise {takenOff === 1 ? 'it keeps' : 'they keep'} them.</span>
              </label>
            )}
          </div>
          <label className="flex items-start gap-2 text-sm text-ink-2">
            <input type="checkbox" className="mt-1" checked={form.replace_others} onChange={(e) => set('replace_others', e.target.checked)} />
            <span>
              Make the routers match this list exactly
              <span className="block text-xs text-ink-3">Removes entries a router has under this name that aren&rsquo;t here. Off, they&rsquo;re left alone. Dynamic entries are never touched.</span>
            </span>
          </label>
          <div>
            <label className="label" htmlFor="sl-notes">Notes</label>
            <textarea id="sl-notes" className="input" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
          </div>

          {preview.data && (
            <div>
              <p className="text-sm font-medium text-ink mb-1">What this does on each router</p>
              <div className="rounded-lg border border-[var(--line)] divide-y divide-[var(--line)] max-h-60 overflow-y-auto">{preview.data.map((p) => <PlanRow key={p.device_id} p={p} />)}</div>
            </div>
          )}
          {error && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(error)}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={!ready || preview.isPending || save.isPending}>
              {(preview.isPending || save.isPending) && <Loader2 className="w-4 h-4 animate-spin inline mr-1" />}
              {preview.isPending ? 'Reading the Routers' : mustPreview ? 'Review' : form.device_ids.length ? 'Save and Sync' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function SharedListsPage() {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<SharedList | 'new' | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const oneSite = useSiteStore((st) => st.currentSiteId) != null;
  const { data, isLoading, error } = useQuery({ queryKey: ['shared-lists'], queryFn: () => sharedListsApi.list().then((r) => r.data) });
  const busy = (data?.devices ?? []).some((s) => s.state === 'running' || s.state === 'removing' || (s.state === 'pending' && s.device_status === 'online'));
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(() => { void qc.invalidateQueries({ queryKey: ['shared-lists'] }); }, 3000);
    return () => window.clearInterval(t);
  }, [busy, qc]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['shared-lists'] });
  const sync = useMutation({ mutationFn: (a: { id: number; device?: number }) => sharedListsApi.sync(a.id, a.device), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: (id: number) => sharedListsApi.remove(id),
    onSuccess: (r) => { setNotice((r.data && r.data.message) || null); void refresh(); },
  });
  const lists = data?.lists ?? [];
  const devicesOf = (id: number) => (data?.devices ?? []).filter((s) => s.list_id === id);
  const actionError = sync.error ?? remove.error;

  return (
    <div className="space-y-6">
      {notice && (
        <div className="card p-3 text-sm flex items-start gap-2 text-ink-2">
          <span className="flex-1">{notice}</span>
          <button type="button" className="text-ink-3" aria-label="Dismiss" onClick={() => setNotice(null)}><X className="w-4 h-4" /></button>
        </div>
      )}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><ListChecks className="w-6 h-6" />Shared Address Lists</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
            Address lists kept in one place and written to the routers you choose, such as your trusted management addresses
            or DNS servers. Change one here and every router on it follows. Lists you don&rsquo;t share stay as they are.
          </p>
        </div>
        {canWrite && <button type="button" className="btn-primary flex items-center gap-1.5" onClick={() => setEditing('new')}><Plus className="w-4 h-4" /> New List</button>}
      </div>
      {isLoading && <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>}
      {(error || actionError) && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(error ?? actionError)}</p>}
      {data && !lists.length && <div className="card p-6 text-sm text-ink-3">No shared lists yet.</div>}

      <div className="space-y-3">
        {lists.map((l) => (
          <div key={l.id} className="card p-4 space-y-3">
            <div className="flex items-start gap-3 flex-wrap">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-semibold text-ink">{l.name}</span>
                  <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3">{FAMILY[l.family]}</span>
                  {l.replace_others && <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3">Exact match</span>}
                  <button type="button" className="text-xs text-blue-600 hover:underline" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                    {l.entries.length} {l.entries.length === 1 ? 'entry' : 'entries'}
                  </button>
                </div>
                {l.notes && <p className="text-xs text-ink-3 mt-1">{l.notes}</p>}
              </div>
              {canWrite && (
                <div className="flex items-center gap-2">
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" disabled={!devicesOf(l.id).length} onClick={() => sync.mutate({ id: l.id })}><RefreshCw className="w-3.5 h-3.5" />Sync Now</button>
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => setEditing(l)}><Pencil className="w-3.5 h-3.5" />Edit</button>
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1 text-red-600"
                    onClick={() => {
                      if (confirm(oneSite
                        ? `Stop sharing ${l.name} with this site's routers? They keep the entries they have.`
                        : `Delete the shared list ${l.name}? The routers keep the entries they have. To remove those too, take the routers off the list first.`)) remove.mutate(l.id);
                    }}><Trash2 className="w-3.5 h-3.5" />Delete</button>
                </div>
              )}
            </div>
            {open === l.id && (
              <div className="rounded-lg bg-[var(--surface-2)] p-3 max-h-60 overflow-y-auto space-y-0.5">
                {l.entries.map((e) => (
                  <div key={e.address} className="text-xs flex gap-2">
                    <span className={clsx('font-mono', e.disabled ? 'line-through text-ink-3' : 'text-ink')}>{e.address}</span>
                    {e.comment && <span className="text-ink-3 truncate">{e.comment}</span>}
                  </div>
                ))}
                {!l.entries.length && <p className="text-xs text-ink-3">Empty.</p>}
              </div>
            )}
            <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)]">
              {!devicesOf(l.id).length && <p className="p-3 text-xs text-ink-3">On no routers here.</p>}
              {devicesOf(l.id).map((s) => (
                <div key={s.device_id} className="flex items-center gap-3 px-3 py-2">
                  <span className="text-sm text-ink flex-1">{s.device_name}</span>
                  <DeviceStatus s={s} />
                  {canWrite && ['failed', 'refused', 'drifted'].includes(s.state) && (
                    <button type="button" className="text-xs text-blue-600 hover:underline flex-shrink-0" onClick={() => sync.mutate({ id: l.id, device: s.device_id })}>{s.state === 'drifted' ? 'Sync' : 'Try again'}</button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {editing && (
        <ListModal list={editing === 'new' ? null : editing} devices={editing === 'new' ? [] : devicesOf(editing.id).map((s) => s.device_id)} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
