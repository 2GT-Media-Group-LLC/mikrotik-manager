import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, AlertCircle, ShieldOff, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { clientsApi, type ClientBlockDevice } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { clientBlockKey, useClientBlock } from '../../hooks/useClientBlock';
import ReviewChangesButton from '../common/ReviewChangesButton';

const DURATIONS: { label: string; minutes: number | null }[] = [
  { label: '1 hour', minutes: 60 },
  { label: '1 day', minutes: 1440 },
  { label: '1 week', minutes: 10080 },
  { label: 'Until unblocked', minutes: null },
];

function Results({ results }: { results: ClientBlockDevice[] }) {
  return (
    <ul className="space-y-0.5">
      {results.map((r) => (
        <li key={r.device_id} className="flex items-start gap-1.5 text-[11px]">
          {r.ok ? <Check className="w-3 h-3 mt-0.5 text-green-600 flex-shrink-0" /> : <AlertCircle className="w-3 h-3 mt-0.5 text-red-500 flex-shrink-0" />}
          <span className={r.ok ? 'text-gray-600 dark:text-slate-300' : 'text-red-600 dark:text-red-400'}>
            {r.name}{r.error ? `: ${r.error}` : ''}{r.guard_note ? ` (${r.guard_note})` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Block a client (or lift its block) on its router and every access point in
 * its site, for a while or until unblocked. The form shows when `open`; a block in
 * place always does.
 */
export default function ClientBlockCard({ mac, name, open, onClose }: { mac: string; name: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { formatDateTime } = useDateTimeFormat();
  const [minutes, setMinutes] = useState<number | null>(60);
  const [reason, setReason] = useState('');
  const key = clientBlockKey(mac);
  const { data: info } = useClientBlock(mac);

  const body = () => ({ ...(minutes != null ? { minutes } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) });
  const block = useMutation({
    mutationFn: () => clientsApi.block(mac, body()).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['clients-blocked'] }); },
  });
  const unblock = useMutation({
    mutationFn: () => clientsApi.unblock(mac).then((r) => r.data),
    onSuccess: () => { block.reset(); onClose(); qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['clients-blocked'] }); },
  });

  if (!info) return null;
  const active = info.block;
  const failedResults = (e: unknown) => (e as { response?: { data?: { results?: ClientBlockDevice[] } } })?.response?.data?.results;

  if (active) {
    return (
        <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-2.5 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-300">
            <Ban className="w-3.5 h-3.5" /> Blocked {active.until ? `until ${formatDateTime(active.until)}` : 'until unblocked'}
          </div>
          <p className="text-[11px] text-red-700/80 dark:text-red-300/80">
            {active.created_by ? `By ${active.created_by}, ` : ''}{formatDateTime(active.created_at)}
            {active.reason ? `: ${active.reason}` : ''}. On {active.devices.filter((d) => d.ok).map((d) => d.name).join(', ') || 'no device'}.
          </p>
          <button onClick={() => unblock.mutate()} disabled={unblock.isPending}
            className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 disabled:opacity-50">
            {unblock.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldOff className="w-3 h-3" />}
            {unblock.isPending ? 'Unblocking…' : 'Unblock'}
          </button>
          {unblock.isError && (
            <div className="text-[11px] text-red-600 dark:text-red-400">
              {apiErrorMessage(unblock.error)}
              {failedResults(unblock.error) && <Results results={failedResults(unblock.error)!} />}
            </div>
          )}
        </div>
    );
  }

  if (!open) return unblock.isSuccess ? <p role="status" className="text-[11px] text-green-600 dark:text-green-400">Unblocked.</p> : null;

  return (
    <div className="space-y-2 border border-red-200 dark:border-red-800 rounded-lg p-2.5">
      <div className="flex flex-wrap gap-1">
        {DURATIONS.map((d) => (
          <button key={d.label} type="button" onClick={() => setMinutes(d.minutes)}
            className={clsx('px-2 py-0.5 rounded text-[11px] border',
              minutes === d.minutes ? 'bg-red-600 border-red-600 text-white' : 'border-gray-300 dark:border-slate-600 text-gray-600 dark:text-slate-300')}>
            {d.label}
          </button>
        ))}
      </div>
      <label className="block text-[10px] text-gray-500 dark:text-slate-400">Reason (optional)
        <input className="input mt-0.5 py-1 text-xs" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Why, for the list of blocked clients" />
      </label>
      <div className="text-[10px] text-gray-500 dark:text-slate-400">
        Blocks {name} on:{' '}
        {info.targets.map((t) => `${t.name} (${t.roles.map((r) => (r === 'router' ? 'router' : 'Wi-Fi')).join(', ')})`).join(', ')}.
        The router drops its traffic; access points turn it away, and it is disconnected now.
        {minutes != null && ' MikroMan lifts the block when the time is up.'}
      </div>
      {info.notes.map((n) => <p key={n} className="text-[10px] text-amber-700 dark:text-amber-400">{n}</p>)}
      {block.isError && (
        <div className="text-[11px] text-red-600 dark:text-red-400">
          {apiErrorMessage(block.error)}
          {failedResults(block.error) && <Results results={failedResults(block.error)!} />}
        </div>
      )}
      {block.data && <Results results={block.data.results} />}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => block.mutate()} disabled={block.isPending}
          className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
          {block.isPending ? <><Loader2 className="w-3 h-3 animate-spin" /> Blocking…</> : <><Ban className="w-3 h-3" /> Block</>}
        </button>
        <ReviewChangesButton className="!text-xs !py-1" request={() => clientsApi.block(mac, body())} onApply={() => block.mutate()} applyLabel="Block" disabled={block.isPending} />
        <button onClick={() => { onClose(); block.reset(); }} className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-slate-300">Cancel</button>
      </div>
    </div>
  );
}
