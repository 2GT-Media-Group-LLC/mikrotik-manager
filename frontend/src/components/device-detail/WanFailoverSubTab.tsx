import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, CheckCircle2, Pencil, RefreshCw, Trash2, Signal } from 'lucide-react';
import clsx from 'clsx';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { GuardedWriteUi, useGuardedWrite } from '../ChangeGuardDialog';
import { wanFailoverApi, type WanFailoverFacts, type WanFailoverStatus } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import {
  EMPTY_WAN_FAILOVER_FORM, uplinkLabel, wanFailoverErrors, wanFailoverForm, wanFailoverInput,
  type WanFailoverField, type WanFailoverForm,
} from '../../utils/wanFailover';

function errMsg(err: unknown) {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || (err as Error)?.message || 'Operation failed';
}

/** The state as a colored pill: green on main, amber on backup. */
export function UplinkBadge({ status, className }: { status: Pick<WanFailoverStatus, 'state' | 'state_since'>; className?: string }) {
  const { formatTime, formatDateTime } = useDateTimeFormat();
  const when = (v: string) => (new Date(v).toDateString() === new Date().toDateString() ? formatTime(v) : formatDateTime(v));
  const tone = status.state === 'main' ? 'ok' : status.state === 'backup' ? 'warn' : 'muted';
  return (
    <span className={clsx('inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full', className,
      tone === 'ok' && 'bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300',
      tone === 'warn' && 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
      tone === 'muted' && 'bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300')}>
      <Signal className="w-3 h-3" />
      {uplinkLabel(status.state, status.state_since, when)}
    </span>
  );
}

/** First guesses for a new setup: the uplink in use now as the main one, an LTE interface as the backup. */
function guess(facts: WanFailoverFacts): WanFailoverForm {
  const usable = facts.interfaces.filter((i) => !i.bridged);
  const main = facts.suggestion?.mainInterface && usable.some((i) => i.name === facts.suggestion!.mainInterface) ? facts.suggestion.mainInterface : '';
  const backup = usable.find((i) => i.name !== main && /^lte/.test(i.type ?? i.name))?.name ?? '';
  return { ...EMPTY_WAN_FAILOVER_FORM, mainInterface: main, mainGateway: main ? facts.suggestion?.mainGateway ?? '' : '', backupInterface: backup };
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
      {error ? <p className="text-xs text-red-500 mt-1">{error}</p> : hint ? <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">{hint}</p> : null}
    </div>
  );
}

/**
 * WAN failover (#654): set up, edit and remove a main uplink with a backup
 * (LTE, or an LTE unit on an Ethernet port), and see which one is in use.
 */
export default function WanFailoverSubTab({ deviceId, deviceName }: { deviceId: number; deviceName?: string }) {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const { formatDateTime } = useDateTimeFormat();
  const { data: status, isLoading, error: loadError, refetch, isFetching } = useQuery({
    queryKey: ['wan-failover', deviceId],
    queryFn: () => wanFailoverApi.get(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
  });
  const configured = !!status?.config;
  const [editing, setEditing] = useState(false);
  const formOpen = canWrite && (editing || (!isLoading && !configured));
  const { data: facts, error: factsError, isLoading: factsLoading } = useQuery({
    queryKey: ['wan-failover-facts', deviceId],
    queryFn: () => wanFailoverApi.facts(deviceId).then((r) => r.data),
    enabled: formOpen,
    staleTime: 60_000,
  });
  // What the user typed; until then the saved setup (Edit) or a first guess from the router.
  const [draft, setDraft] = useState<WanFailoverForm | null>(null);
  const form: WanFailoverForm | null = !formOpen ? null
    : draft ?? (status?.config ? wanFailoverForm(status.config) : facts ? guess(facts) : null);
  const setForm = setDraft;
  const [message, setMessage] = useState<{ ok: boolean; text: string; items?: string[] } | null>(null);

  const errs = form ? wanFailoverErrors(form) : {};
  const valid = !!form && Object.keys(errs).length === 0;
  const input = form ? wanFailoverInput(form) : null;
  // The router's own say, once the form is complete: what it would do, and what stops it.
  const debounced = useDebouncedValue(valid ? JSON.stringify(input) : null, 600);
  const { data: plan, isFetching: planning, error: planError } = useQuery({
    queryKey: ['wan-failover-plan', deviceId, debounced],
    queryFn: () => wanFailoverApi.plan(deviceId, JSON.parse(debounced!)).then((r) => r.data),
    enabled: formOpen && !!debounced,
    staleTime: 15_000,
  });
  const blocked = !valid || !plan || planning || plan.problems.length > 0 || debounced !== JSON.stringify(input);

  const done = (text: string, items?: string[]) => {
    qc.invalidateQueries({ queryKey: ['wan-failover', deviceId] });
    qc.invalidateQueries({ queryKey: ['wan-failover-facts', deviceId] });
    qc.invalidateQueries({ queryKey: ['routing', deviceId] });
    qc.invalidateQueries({ queryKey: ['devices'] });
    setMessage({ ok: true, text, items });
    setEditing(false);
    setForm(null);
  };
  const applyRequest = (confirm = false) => wanFailoverApi.apply(deviceId, input!, confirm);
  const apply = useMutation({
    mutationFn: (confirm: boolean) => applyRequest(confirm),
    onSuccess: (r) => { guard.onSuccess(r); done(r.data.message, r.data.warnings); },
    onError: guard.onError(() => apply.mutate(true), (e) => setMessage({ ok: false, text: errMsg(e) })),
  });
  const removeRequest = (confirm = false) => wanFailoverApi.remove(deviceId, confirm);
  const remove = useMutation({
    mutationFn: (confirm: boolean) => removeRequest(confirm),
    onSuccess: (r) => { guard.onSuccess(r); done(r.data.message, r.data.warnings); },
    onError: guard.onError(() => remove.mutate(true), (e) => setMessage({ ok: false, text: errMsg(e) })),
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading…</div>;
  if (loadError) return <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{errMsg(loadError)}</div>;

  const set = (k: keyof WanFailoverForm, v: string) => { if (form) setDraft({ ...form, [k]: v }); };
  const ifaceOptions = (facts?.interfaces ?? []);
  const ifaceSelect = (k: 'mainInterface' | 'backupInterface') => (
    <select className={clsx('input', errs[k] && 'border-red-400')} value={form?.[k] ?? ''} onChange={(e) => set(k, e.target.value)}>
      <option value="">Choose…</option>
      {ifaceOptions.map((i) => (
        <option key={i.name} value={i.name} disabled={i.bridged}>
          {i.name}{i.addresses.length ? ` (${i.addresses.join(', ')})` : ''}{i.bridged ? ' (bridge port)' : !i.running ? ' (down)' : ''}{i.dhcp ? ' DHCP' : ''}
        </option>
      ))}
    </select>
  );
  const ifaceOf = (name: string | undefined) => ifaceOptions.find((i) => i.name === name);
  const gwHint = (name: string | undefined) => {
    const i = ifaceOf(name);
    if (!i) return undefined;
    if (i.dhcp && i.dhcp_gateway) return `DHCP gives ${i.dhcp_gateway} now.`;
    return i.point_to_point ? 'Leave empty to use the interface itself.' : 'The next hop on this link.';
  };
  const fieldErr = (k: WanFailoverField) => errs[k];
  const history = status?.history ?? [];

  return (
    <div className="space-y-4">
      <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={deviceName} pending={apply.isPending || remove.isPending} />
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">WAN Failover</h3>
          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
            A main uplink checked by pinging addresses beyond the ISP, and a backup the router moves to when they stop answering.
          </p>
        </div>
        <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-1.5 text-xs py-1.5">
          <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh
        </button>
      </div>

      {message && (
        <div className={clsx('flex items-start gap-2 text-sm rounded-lg p-3', message.ok ? 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300' : 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300')}>
          {message.ok ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />}
          <div className="flex-1">
            <p>{message.text}</p>
            {message.items?.map((w) => <p key={w} className="text-xs mt-1">{w}</p>)}
          </div>
          <button onClick={() => setMessage(null)} className="text-xs underline">Dismiss</button>
        </div>
      )}

      {configured && status?.config && (
        <div className="card p-4 space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <UplinkBadge status={status} />
            {status.checked_at && <span className="text-xs text-gray-500 dark:text-slate-400">Checked {formatDateTime(status.checked_at, { second: '2-digit' })}</span>}
            <div className="flex-1" />
            {canWrite && !editing && (
              <>
                <button onClick={() => { setEditing(true); setMessage(null); }} className="btn-secondary text-sm flex items-center gap-1.5"><Pencil className="w-3.5 h-3.5" /> Edit</button>
                <button
                  onClick={() => { if (confirm(`Remove WAN failover from ${deviceName ?? 'this router'}? The default route it replaced is switched back on.`)) remove.mutate(false); }}
                  disabled={remove.isPending} className="btn-secondary text-sm flex items-center gap-1.5 text-red-600">
                  {remove.isPending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />} Remove
                </button>
                <ReviewChangesButton request={() => removeRequest(false)} onApply={() => remove.mutate(false)} applyLabel="Remove Failover" deviceName={deviceName} disabled={remove.isPending} />
              </>
            )}
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
            <div><dt className="text-xs text-gray-500 dark:text-slate-400">Main uplink</dt>
              <dd className="font-mono">{status.config.mainInterface}{status.config.mainGateway ? ` via ${status.config.mainGateway}` : ''}</dd></div>
            <div><dt className="text-xs text-gray-500 dark:text-slate-400">Backup uplink</dt>
              <dd className="font-mono">{status.config.backupInterface}{status.config.backupGateway ? ` via ${status.config.backupGateway}` : ''} <span className="text-xs text-gray-400">distance {status.config.backupDistance}</span></dd></div>
            <div><dt className="text-xs text-gray-500 dark:text-slate-400">Probes</dt>
              <dd className="font-mono">{status.config.probes.join(', ')}</dd></div>
          </dl>
          <div>
            <h4 className="text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">Recent Switchovers</h4>
            {history.length === 0 ? (
              <p className="text-xs text-gray-500 dark:text-slate-400">None seen yet.</p>
            ) : (
              <ul className="text-xs space-y-0.5">
                {history.slice(0, 10).map((h) => (
                  <li key={h.at + h.state} className="flex gap-3">
                    <span className="text-gray-500 dark:text-slate-400 w-40">{formatDateTime(h.at, { second: '2-digit' })}</span>
                    <span>{uplinkLabel(h.state, null, () => '')}{h.gateway ? <span className="text-gray-400 font-mono"> ({h.gateway})</span> : null}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {!configured && !canWrite && <p className="text-center py-8 text-gray-400 dark:text-slate-500">No WAN failover is set up on this router.</p>}

      {formOpen && (
        <div className="card p-4 space-y-4">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">{configured ? 'Edit WAN Failover' : 'Set Up WAN Failover'}</h4>
          {factsLoading && <p className="text-sm text-gray-400">Reading the router…</p>}
          {factsError && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{errMsg(factsError)}</div>}
          {facts && facts.ros_major < 7 && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />WAN failover setup needs RouterOS 7.</div>}
          {form && facts && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Main uplink interface" error={fieldErr('mainInterface')}>{ifaceSelect('mainInterface')}</Field>
                <Field label="Main gateway" error={fieldErr('mainGateway')} hint={gwHint(form.mainInterface)}>
                  <input className={clsx('input font-mono', errs.mainGateway && 'border-red-400')} value={form.mainGateway} placeholder="192.0.2.1"
                    onChange={(e) => set('mainGateway', e.target.value)} />
                </Field>
                <Field label="Backup uplink interface" error={fieldErr('backupInterface')} hint="An LTE interface, or the Ethernet port an LTE unit is on.">{ifaceSelect('backupInterface')}</Field>
                <Field label="Backup gateway" error={fieldErr('backupGateway')} hint={gwHint(form.backupInterface)}>
                  <input className={clsx('input font-mono', errs.backupGateway && 'border-red-400')} value={form.backupGateway} placeholder="198.51.100.1"
                    onChange={(e) => set('backupGateway', e.target.value)} />
                </Field>
                <Field label="Probe address" error={fieldErr('probe1')} hint="Pinged through the main uplink only. A public resolver works well.">
                  <input className={clsx('input font-mono', errs.probe1 && 'border-red-400')} value={form.probe1} placeholder="1.1.1.1"
                    onChange={(e) => set('probe1', e.target.value)} />
                </Field>
                <Field label="Second probe address (optional)" error={fieldErr('probe2')} hint="The router fails over only when both stop answering.">
                  <input className={clsx('input font-mono', errs.probe2 && 'border-red-400')} value={form.probe2} placeholder="9.9.9.9"
                    onChange={(e) => set('probe2', e.target.value)} />
                </Field>
                <Field label="Backup route distance" error={fieldErr('backupDistance')}>
                  <input type="number" min={2} max={250} className={clsx('input', errs.backupDistance && 'border-red-400')} value={form.backupDistance}
                    onChange={(e) => set('backupDistance', e.target.value)} />
                </Field>
              </div>

              {valid && (planning || debounced !== JSON.stringify(input)) && <p className="text-xs text-gray-400 flex items-center gap-1.5"><RefreshCw className="w-3 h-3 animate-spin" /> Checking with the router…</p>}
              {planError && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{errMsg(planError)}</div>}
              {valid && plan && !planning && (
                <div className="space-y-2">
                  {plan.problems.map((p) => <div key={p} className="flex items-start gap-2 text-sm text-red-600 dark:text-red-400"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />{p}</div>)}
                  {plan.warnings.map((w) => <div key={w} className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{w}</div>)}
                  {!plan.problems.length && (plan.steps.length ? (
                    <div className="text-sm">
                      <p className="text-xs font-semibold text-gray-700 dark:text-slate-300">What MikroTik Manager changes, under Change Guard</p>
                      <ol className="list-decimal ml-5 text-xs text-gray-600 dark:text-slate-300 space-y-0.5 mt-1">{plan.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                    </div>
                  ) : <p className="text-xs text-gray-500 dark:text-slate-400">The router already has exactly this; nothing to change.</p>)}
                </div>
              )}

              <div className="flex gap-2 flex-wrap">
                <button onClick={() => apply.mutate(false)} disabled={blocked || apply.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {apply.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {configured ? 'Save Changes' : 'Set Up Failover'}
                </button>
                <ReviewChangesButton request={() => applyRequest(false)} onApply={() => apply.mutate(false)} applyLabel={configured ? 'Save Changes' : 'Set Up Failover'}
                  deviceName={deviceName} disabled={blocked || apply.isPending} />
                {configured && <button onClick={() => { setEditing(false); setForm(null); }} className="btn-secondary text-sm">Cancel</button>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
