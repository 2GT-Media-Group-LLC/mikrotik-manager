import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Pencil, Power, RefreshCw, Check, X, AlertCircle, AlertTriangle, Network } from 'lucide-react';
import clsx from 'clsx';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import { devicesApi, type QueueTreeEntry, type QueueTreeView } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { formatBytes } from '../../utils/formatBytes';
import {
  treeRows, parentChoices, formFromEntry, queueTreePayload, queueTreeFormErrors, packetMarkError, formatRate, formatBps,
  descendantsOf, attachmentOf, EMPTY_QUEUE_TREE_FORM, type QueueTreeForm,
} from '../../utils/queueTree';

function errMsg(err: unknown) {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Operation failed';
}

const rate = (n: number) => (n ? formatRate(n) : '—');

function FieldError({ text }: { text?: string }) {
  return text ? <p className="text-xs text-red-500 mt-1">{text}</p> : null;
}

/** Packet marks as chips, picked from the mangle rules' marks or typed. */
function PacketMarks({ value, onChange, known, error }: { value: string[]; onChange: (v: string[]) => void; known: string[]; error?: string }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const m = draft.trim();
    if (m && !value.includes(m)) onChange([...value, m]);
    setDraft('');
  };
  const draftError = draft.trim() ? packetMarkError(draft.trim()) : null;
  return (
    <div>
      <label className="label">Packet Marks</label>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-1.5">
          {value.map((m) => (
            <span key={m} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-gray-100 dark:bg-slate-700 font-mono text-xs text-gray-700 dark:text-slate-200">
              {m}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== m))} className="text-gray-400 hover:text-red-500" title={`Remove ${m}`}><X className="w-3 h-3" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input className="input font-mono" list="queue-tree-marks" value={draft} placeholder={known.length ? 'Pick or type a mark' : 'Type a mark'}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!draftError) add(); } }} />
        <button type="button" onClick={add} disabled={!draft.trim() || !!draftError} className="btn-secondary text-xs px-3">Add</button>
      </div>
      <datalist id="queue-tree-marks">
        {known.filter((m) => !value.includes(m)).map((m) => <option key={m} value={m} />)}
        {!value.includes('no-mark') && <option value="no-mark">Packets no mangle rule marked</option>}
      </datalist>
      <FieldError text={draftError ?? error} />
      <p className="text-xs text-gray-400 mt-1">
        {known.length ? 'The marks your mangle rules set are listed. ' : 'No mangle rule on this device sets a packet mark yet. '}
        A queue with children takes its traffic from them. Several marks need RouterOS 7.
      </p>
    </div>
  );
}

function QueueTreeModal({ title, view, editing, form, setForm, onSave, onReview, onClose, pending, error, deviceName }: {
  title: string; view: QueueTreeView; editing: QueueTreeEntry | null; form: QueueTreeForm;
  setForm: React.Dispatch<React.SetStateAction<QueueTreeForm>>; onSave: () => void; onReview: () => Promise<unknown>;
  onClose: () => void; pending: boolean; error: string; deviceName?: string;
}) {
  const set = <K extends keyof QueueTreeForm>(k: K, v: QueueTreeForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const errs = queueTreeFormErrors(form, {
    entries: view.entries, interfaces: view.interfaces, queueTypes: view.queue_types, rosMajor: view.ros_major, editing: editing ?? undefined,
  });
  const invalid = Object.keys(errs).length > 0;
  const root = attachmentOf(view.entries.filter((e) => e.id !== editing?.id), form.parent);
  const attached = root === 'global' || (root && view.interfaces.includes(root)) ? root : null;
  const choices = parentChoices(view.entries, view.interfaces, editing?.name);
  // A parent the lists don't have (a removed queue, say) stays selectable so editing doesn't change it.
  const offered = form.parent === 'global' || choices.interfaces.includes(form.parent) || choices.queues.includes(form.parent);
  const rateField = (label: string, value: string, error: string | undefined, onChange: (v: string) => void, placeholder: string) => (
    <div>
      <label className="label">{label}</label>
      <input className={clsx('input font-mono', error && 'border-red-400')} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      <FieldError text={error} />
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h3 className="font-semibold text-gray-900 dark:text-white">{title}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Name</label>
              <input className={clsx('input', errs.name && 'border-red-400')} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. guests-down" />
              <FieldError text={errs.name} />
            </div>
            <div>
              <label className="label">Parent</label>
              <select className={clsx('input', errs.parent && 'border-red-400')} value={form.parent} onChange={(e) => set('parent', e.target.value)}>
                <option value="global">global (all traffic)</option>
                {choices.interfaces.length > 0 && (
                  <optgroup label="Interfaces">{choices.interfaces.map((i) => <option key={i} value={i}>{i}</option>)}</optgroup>
                )}
                {choices.queues.length > 0 && (
                  <optgroup label="Queues">{choices.queues.map((q) => <option key={q} value={q}>{q}</option>)}</optgroup>
                )}
                {!offered && form.parent && <option value={form.parent}>{form.parent} (not found)</option>}
              </select>
              <FieldError text={errs.parent} />
            </div>
          </div>

          <PacketMarks value={form.packetMarks} onChange={(v) => set('packetMarks', v)} known={view.packet_marks} error={errs.packetMarks} />

          <div className="grid grid-cols-2 gap-3">
            {rateField('Limit At', form.limitAt, errs.limitAt, (v) => set('limitAt', v), 'guaranteed, e.g. 5M')}
            {rateField('Max Limit', form.maxLimit, errs.maxLimit, (v) => set('maxLimit', v), 'e.g. 50M')}
          </div>
          <div className="grid grid-cols-3 gap-3">
            {rateField('Burst Limit', form.burstLimit, errs.burstLimit, (v) => set('burstLimit', v), 'none')}
            {rateField('Burst Threshold', form.burstThreshold, errs.burstThreshold, (v) => set('burstThreshold', v), 'none')}
            <div>
              <label className="label">Burst Time</label>
              <input className={clsx('input font-mono', errs.burstTime && 'border-red-400')} value={form.burstTime} placeholder="e.g. 10s" onChange={(e) => set('burstTime', e.target.value)} />
              <FieldError text={errs.burstTime} />
            </div>
          </div>
          <p className="text-xs text-gray-400">Rates are bits per second: <span className="font-mono">512k</span>, <span className="font-mono">10M</span>, <span className="font-mono">1G</span>. Leave a rate empty for no limit.</p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Priority</label>
              <select className={clsx('input', errs.priority && 'border-red-400')} value={form.priority} onChange={(e) => set('priority', e.target.value)}>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((p) => <option key={p} value={String(p)}>{p}{p === 1 ? ' (first)' : p === 8 ? ' (last)' : ''}</option>)}
              </select>
              <FieldError text={errs.priority} />
            </div>
            <div>
              <label className="label">Queue Type</label>
              <select className={clsx('input', errs.queue && 'border-red-400')} value={form.queue} onChange={(e) => set('queue', e.target.value)}>
                {!editing && <option value="">Device default</option>}
                {(view.queue_types ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
                {form.queue && !(view.queue_types ?? []).includes(form.queue) && <option value={form.queue}>{form.queue}</option>}
              </select>
              <FieldError text={errs.queue} />
            </div>
          </div>

          <div>
            <label className="label">Comment</label>
            <input className={clsx('input', errs.comment && 'border-red-400')} value={form.comment} onChange={(e) => set('comment', e.target.value)} placeholder="Optional" />
            <FieldError text={errs.comment} />
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
            <input type="checkbox" checked={form.disabled} onChange={(e) => set('disabled', e.target.checked)} /> Disabled
          </label>
          {!form.disabled && attached && (
            <p className="text-xs text-amber-600 dark:text-amber-400 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
              {attached === 'global'
                ? 'Under global, this queue can shape any traffic the router handles, MikroMan\'s connection included, so Change Guard applies it with auto-revert.'
                : `This queue shapes traffic leaving ${attached}. If MikroMan's connection to this device uses ${attached}, Change Guard applies it with auto-revert.`}
            </p>
          )}

          {error && (
            <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" /><p className="text-sm text-red-600 dark:text-red-400">{error}</p>
            </div>
          )}
          <div className="flex items-center justify-end gap-3 pt-1">
            <button onClick={onClose} className="btn-secondary">Cancel</button>
            <ReviewChangesButton request={onReview} onApply={onSave} applyLabel="Save" deviceName={deviceName} disabled={pending || invalid} />
            <button onClick={onSave} disabled={pending || invalid} className="btn-primary flex items-center gap-2">
              {pending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Queue Tree (#675): hierarchical queues on global or an interface, fed by packet marks. */
export default function QueueTreeCard({ deviceId, deviceName }: { deviceId: number; deviceName?: string }) {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const [modal, setModal] = useState<{ editing: QueueTreeEntry | null } | null>(null);
  const [form, setForm] = useState<QueueTreeForm>(EMPTY_QUEUE_TREE_FORM);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');

  const { data, isLoading, error: loadError, refetch, isFetching } = useQuery({
    queryKey: ['queue-tree', deviceId], queryFn: () => devicesApi.getQueueTree(deviceId).then((r) => r.data),
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['queue-tree', deviceId] });

  const saveRequest = (confirm = false) => {
    const body = { ...queueTreePayload(form), ...(confirm ? { confirm_lockout: true } : {}) };
    return modal?.editing ? devicesApi.updateQueueTreeEntry(deviceId, modal.editing.id, body) : devicesApi.addQueueTreeEntry(deviceId, body);
  };
  const save = useMutation({
    mutationFn: (confirm: boolean) => saveRequest(confirm),
    onSuccess: (r) => { guard.onSuccess(r); invalidate(); setModal(null); setErr(''); },
    onError: guard.onError(() => save.mutate(true), (e) => setErr(errMsg(e))),
  });
  const toggle = useMutation({
    mutationFn: ({ e, confirm }: { e: QueueTreeEntry; confirm: boolean }) =>
      devicesApi.updateQueueTreeEntry(deviceId, e.id, { disabled: !e.disabled, ...(confirm ? { confirm_lockout: true } : {}) }),
    onSuccess: (r) => { guard.onSuccess(r); invalidate(); setNote(''); },
    onError: (e, v) => guard.onError(() => toggle.mutate({ ...v, confirm: true }), (x) => setNote(errMsg(x)))(e),
  });
  const remove = useMutation({
    mutationFn: (e: QueueTreeEntry) => devicesApi.removeQueueTreeEntry(deviceId, e.id),
    onSuccess: (r) => { guard.onSuccess(r); invalidate(); setNote(''); },
    onError: (e) => setNote(errMsg(e)),
  });

  const openAdd = () => { setForm(EMPTY_QUEUE_TREE_FORM); setErr(''); setModal({ editing: null }); };
  const openEdit = (e: QueueTreeEntry) => { setForm(formFromEntry(e)); setErr(''); setModal({ editing: e }); };
  const askRemove = (e: QueueTreeEntry) => {
    const below = data ? descendantsOf(data.entries, e.name).length : 0;
    const msg = below ? `Remove queue "${e.name}" and the ${below} queue${below === 1 ? '' : 's'} below it?` : `Remove queue "${e.name}"?`;
    if (confirm(msg)) remove.mutate(e);
  };

  const entries = data?.entries ?? [];
  const rows = treeRows(entries);
  const names = new Set(entries.map((e) => e.name));
  const busy = save.isPending || toggle.isPending || remove.isPending;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-indigo-50 dark:bg-indigo-900/20 rounded-lg flex items-center justify-center"><Network className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" /></div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Queue Tree <span className="text-gray-400 font-normal">({entries.length})</span></h3>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-1.5 text-xs py-1.5"><RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh</button>
          {canWrite && data && <button onClick={openAdd} className="btn-primary flex items-center gap-1.5 text-xs py-1.5"><Plus className="w-3.5 h-3.5" /> Add Queue</button>}
        </div>
      </div>
      <p className="text-xs text-gray-400">Queue trees shape traffic that mangle rules mark, under a parent: global, an interface, or another queue. Rates and counters are as of the last refresh.</p>

      <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={deviceName} pending={busy} />
      {note && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{note}</div>}

      {isLoading ? <div className="text-center py-8 text-gray-400"><RefreshCw className="w-4 h-4 animate-spin inline mr-2" />Loading…</div>
        : loadError ? <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{errMsg(loadError)}</div>
        : rows.length === 0 ? <div className="card p-8 text-center text-gray-400">No queue tree entries.</div>
        : (
          <div className="card overflow-hidden overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                  <th className="table-header px-3 py-2.5 text-left">Name</th>
                  <th className="table-header px-3 py-2.5 text-left">Parent</th>
                  <th className="table-header px-3 py-2.5 text-left">Packet Marks</th>
                  <th className="table-header px-3 py-2.5 text-left">Limit At</th>
                  <th className="table-header px-3 py-2.5 text-left">Max Limit</th>
                  <th className="table-header px-3 py-2.5 text-left">Priority</th>
                  <th className="table-header px-3 py-2.5 text-left">Queue Type</th>
                  <th className="table-header px-3 py-2.5 text-left">Rate</th>
                  <th className="table-header px-3 py-2.5 text-left">Bytes</th>
                  {canWrite && <th className="table-header px-3 py-2.5 w-24" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700">
                {rows.map(({ entry: e, depth }) => {
                  const missingParent = e.parent !== 'global' && !names.has(e.parent) && !(data?.interfaces ?? []).includes(e.parent);
                  return (
                    <tr key={e.id} className={clsx('hover:bg-gray-50 dark:hover:bg-slate-700/30', e.disabled && 'opacity-40')}>
                      <td className="px-3 py-2 text-xs font-medium text-gray-900 dark:text-white whitespace-nowrap">
                        <span style={{ paddingLeft: `${depth * 1.25}rem` }} className="inline-flex items-center gap-1">
                          {depth > 0 && <span className="text-gray-300 dark:text-slate-600">└</span>}
                          {e.name}
                          {e.invalid && !e.disabled && (
                            <span title={missingParent ? 'Its parent no longer exists' : 'RouterOS marks it invalid: its parent is missing, disabled or invalid'}
                              className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 text-[10px] font-normal">invalid</span>
                          )}
                          {e.dynamic && <span className="ml-1 text-[10px] text-gray-400 font-normal">dynamic</span>}
                        </span>
                        {e.comment && <div className="text-[11px] text-gray-400 italic font-normal" style={{ paddingLeft: `${depth * 1.25}rem` }}>{e.comment}</div>}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-600 dark:text-slate-300">{missingParent ? <span className="text-amber-600">{e.parent} (removed)</span> : e.parent}</td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-600 dark:text-slate-300">{e.packetMarks.length ? e.packetMarks.join(', ') : '—'}</td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-600 dark:text-slate-300">{rate(e.limitAt)}</td>
                      <td className="px-3 py-2 font-mono text-xs text-emerald-600 dark:text-emerald-400">{rate(e.maxLimit)}</td>
                      <td className="px-3 py-2 text-xs text-gray-600 dark:text-slate-300 tabular-nums">{e.priority}</td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-500 dark:text-slate-400">{e.queue || '—'}</td>
                      <td className="px-3 py-2 text-xs text-gray-600 dark:text-slate-300 tabular-nums whitespace-nowrap">{formatBps(e.rate)}</td>
                      <td className="px-3 py-2 text-xs text-gray-600 dark:text-slate-300 tabular-nums whitespace-nowrap"
                        title={e.dropped ? `${e.dropped.toLocaleString()} packets dropped` : undefined}>
                        {e.bytes === null ? '—' : formatBytes(e.bytes)}
                        {!!e.dropped && <span className="ml-1 text-amber-600 dark:text-amber-400">({e.dropped.toLocaleString()} dropped)</span>}
                      </td>
                      {canWrite && (
                        <td className="px-3 py-2">
                          {!e.dynamic && (
                            <div className="flex items-center gap-1 justify-end">
                              <button onClick={() => toggle.mutate({ e, confirm: false })} disabled={busy} title={e.disabled ? 'Enable' : 'Disable'}
                                className={clsx('p-1 rounded', e.disabled ? 'text-gray-400 hover:text-green-500' : 'text-green-500 hover:text-gray-400')}><Power className="w-3.5 h-3.5" /></button>
                              <button onClick={() => openEdit(e)} disabled={busy} title="Edit" className="p-1 rounded text-gray-400 hover:text-blue-500"><Pencil className="w-3.5 h-3.5" /></button>
                              <button onClick={() => askRemove(e)} disabled={busy} title="Remove" className="p-1 rounded text-gray-400 hover:text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      {modal && data && (
        <QueueTreeModal title={modal.editing ? 'Edit Queue Tree Entry' : 'Add Queue Tree Entry'} view={data} editing={modal.editing}
          form={form} setForm={setForm} pending={save.isPending} error={err} deviceName={deviceName}
          onClose={() => setModal(null)} onSave={() => save.mutate(false)} onReview={() => saveRequest(false)} />
      )}
    </div>
  );
}
