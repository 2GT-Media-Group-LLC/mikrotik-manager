import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, RefreshCw, Undo2, X, CalendarClock, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { timedChangesApi } from '../services/api';
import type { TimedChange } from '../types';
import { useAuthStore } from '../store/authStore';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { TIMED_STATUS, revertAtError, revertAtIso, toLocalInput } from '../utils/timedChange';
import { changeErrorText } from '../utils/changeError';
import { LockoutVerdictDialog, lockoutVerdictOf, type LockoutVerdict } from './ChangeGuardDialog';

const TONE: Record<string, string> = {
  blue: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  green: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  red: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  gray: 'bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300',
};

/** Whether the account may change this row's switch: operator or admin in its site. */
function useMayWrite(): (row: TimedChange) => boolean {
  const user = useAuthStore((s) => s.user);
  return (row) => {
    if (!user || user.display) return false;
    if (user.siteRoles) {
      const role = row.site_id == null ? null : user.siteRoles[String(row.site_id)];
      return role === 'operator' || role === 'admin';
    }
    return user.role === 'admin' || user.role === 'operator';
  };
}

/**
 * Timed changes (#580): port changes the switch puts back by itself. On the
 * Timed changes page for the fleet, and on a device's Ports tab for its own.
 */
export default function TimedChangesList({ deviceId, openOnly = false, asCard = false }: {
  deviceId?: number;
  /** Only those still to happen; nothing at all when there are none. */
  openOnly?: boolean;
  /** In a card with a heading, for a device page. */
  asCard?: boolean;
}) {
  const queryClient = useQueryClient();
  const { formatDateTime } = useDateTimeFormat();
  const mayWrite = useMayWrite();
  const [moving, setMoving] = useState<{ id: number; value: string } | null>(null);
  const [notice, setNotice] = useState<{ id: number; text: string; bad?: boolean } | null>(null);
  const [lockout, setLockout] = useState<{ id: number; verdict: LockoutVerdict } | null>(null);

  const listQ = useQuery({
    queryKey: ['timed-changes', deviceId ?? 'all', openOnly],
    queryFn: () => timedChangesApi.list({ deviceId, status: openOnly ? 'open' : 'all' }).then((r) => r.data),
    refetchInterval: 30_000,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['timed-changes'] });
    if (deviceId) void queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
  };
  const fail = (id: number, err: unknown, fallback: string) => setNotice({ id, text: changeErrorText(err, fallback), bad: true });

  const move = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ id, value }: { id: number; value: string }) => timedChangesApi.move(id, revertAtIso(value)),
    onSuccess: (r, v) => { setMoving(null); setNotice({ id: v.id, text: r.data.note ?? r.data.message }); refresh(); },
    onError: (err, v) => fail(v.id, err, 'Could not move it.'),
  });
  const cancel = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: number) => timedChangesApi.cancel(id),
    onSuccess: (r, id) => { setNotice({ id, text: r.data.message }); refresh(); },
    onError: (err, id) => fail(id, err, 'Could not cancel it.'),
  });
  const back = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ id, confirm }: { id: number; confirm?: boolean }) => timedChangesApi.changeBack(id, confirm),
    onSuccess: (r, v) => { setLockout(null); setNotice({ id: v.id, text: r.data.message, bad: !r.data.ok }); refresh(); },
    onError: (err, v) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) { setLockout({ id: v.id, verdict }); return; }
      fail(v.id, err, 'Could not change it back.');
    },
  });
  const remove = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: number) => timedChangesApi.remove(id),
    onSuccess: () => refresh(),
    onError: (err, id) => fail(id, err, 'Could not remove it.'),
  });
  const [cleared, setCleared] = useState<{ text: string; bad?: boolean } | null>(null);
  const clear = useMutation({
    meta: { inlineError: true },
    mutationFn: () => timedChangesApi.clearFinished(deviceId),
    onSuccess: (r) => { setCleared({ text: r.data.message }); refresh(); },
    onError: (err) => setCleared({ text: changeErrorText(err, 'Could not clear the history.'), bad: true }),
  });
  const busy = move.isPending || cancel.isPending || back.isPending || remove.isPending || clear.isPending;

  const rows = listQ.data ?? [];
  if (listQ.isLoading) return <div className="text-sm text-gray-400 flex items-center gap-2"><RefreshCw className="w-4 h-4 animate-spin" /> Loading…</div>;
  if (listQ.isError) return <p className="text-sm text-red-600 dark:text-red-400">Could not load timed changes.</p>;
  if (!rows.length) {
    return openOnly ? null : (
      <p className="text-sm text-gray-500 dark:text-slate-400">
        No timed changes yet. When you change a port&apos;s VLANs, tick <b>Change back at a set time</b> in the port editor.
      </p>
    );
  }

  const moveError = moving ? revertAtError(moving.value) : null;
  // Finished ones this account may remove (#700); the switch keeps nothing for them.
  const finished = rows.filter((r) => r.status !== 'scheduled' && mayWrite(r));
  const lockoutRow = lockout ? rows.find((r) => r.id === lockout.id) : undefined;

  const list = (
    <div className="space-y-2">
      {!openOnly && finished.length > 1 && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {cleared && <span className={clsx('text-xs', cleared.bad ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400')}>{cleared.text}</span>}
          <button className="btn-secondary py-1 text-xs flex items-center gap-1" disabled={busy}
            title="Remove every finished timed change from this list. Nothing is changed on the switches."
            onClick={() => {
              if (!window.confirm(`Remove ${finished.length} finished timed changes from the history? Nothing is changed on the switches.`)) return;
              setCleared(null); clear.mutate();
            }}>
            <Trash2 className="w-3.5 h-3.5" /> Clear Finished
          </button>
        </div>
      )}
      {rows.map((r) => {
        const st = TIMED_STATUS[r.status] ?? { label: r.status, tone: 'gray' as const };
        const open = r.status === 'scheduled';
        const canAct = open && mayWrite(r);
        // Not put back, and nothing on the switch will do it now.
        const canChangeBack = (open || r.status === 'missed' || r.status === 'removed') && mayWrite(r);
        const canRemove = !open && mayWrite(r);
        return (
          <div key={r.id} className="rounded-lg border border-gray-200 dark:border-slate-700 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Clock className="w-4 h-4 text-gray-400 shrink-0" />
              {!deviceId && (
                <Link to={`/devices/${r.device_id}?tab=ports`} className="font-medium text-blue-600 dark:text-blue-400 hover:underline">
                  {r.device_name}
                </Link>
              )}
              <span className="text-gray-800 dark:text-slate-200">{r.summary}</span>
              <span className={clsx('px-2 py-0.5 rounded text-xs font-medium', TONE[st.tone])}>{st.label}</span>
            </div>
            <div className="mt-1 text-xs text-gray-500 dark:text-slate-400 pl-7">
              {open ? 'Changes back' : 'Was due'} {formatDateTime(r.revert_at)}
              {r.created_by ? ` · set by ${r.created_by}` : ''}
              {!deviceId && r.site_name ? ` · ${r.site_name}` : ''}
            </div>
            {r.message && (
              <p className={clsx('mt-1 text-xs pl-7', r.status === 'failed' || r.status === 'missed' ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-slate-400')}>
                {r.message}
              </p>
            )}
            {notice?.id === r.id && (
              <p className={clsx('mt-1 text-xs pl-7', notice.bad ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400')}>{notice.text}</p>
            )}
            {moving?.id === r.id && (
              <div className="mt-2 pl-7 flex flex-wrap items-start gap-2">
                <div>
                  <input
                    type="datetime-local"
                    className={clsx('input py-1', moveError && 'border-red-400')}
                    aria-label="New change-back time"
                    value={moving.value}
                    onChange={(e) => setMoving({ id: r.id, value: e.target.value })}
                  />
                  {moveError && <p className="text-xs text-red-600 dark:text-red-400 mt-1">{moveError}</p>}
                </div>
                <button className="btn-primary py-1" disabled={busy || !!moveError} onClick={() => move.mutate(moving)}>Save</button>
                <button className="btn-secondary py-1" onClick={() => setMoving(null)}>Cancel</button>
              </div>
            )}
            {(canChangeBack || canRemove) && moving?.id !== r.id && (
              <div className="mt-2 pl-7 flex flex-wrap gap-2">
                {canAct && (
                  <button className="btn-secondary py-1 text-xs flex items-center gap-1" disabled={busy}
                    onClick={() => { setNotice(null); setMoving({ id: r.id, value: toLocalInput(new Date(r.revert_at)) }); }}>
                    <CalendarClock className="w-3.5 h-3.5" /> Change time
                  </button>
                )}
                {canChangeBack && <button className="btn-secondary py-1 text-xs flex items-center gap-1" disabled={busy}
                  onClick={() => { setNotice(null); back.mutate({ id: r.id }); }}>
                  <Undo2 className="w-3.5 h-3.5" /> Change back now
                </button>}
                {canAct && <button className="btn-secondary py-1 text-xs flex items-center gap-1" disabled={busy}
                  onClick={() => {
                    if (!window.confirm(`Cancel this timed change? ${r.port} keeps its current settings.`)) return;
                    setNotice(null); cancel.mutate(r.id);
                  }}>
                  <X className="w-3.5 h-3.5" /> Cancel
                </button>}
                {canRemove && <button className="btn-secondary py-1 text-xs flex items-center gap-1" disabled={busy}
                  title="Remove it from this list. Nothing is changed on the switch."
                  onClick={() => {
                    const left = canChangeBack ? ` ${r.port} wasn't changed back, and Change back now goes with it.` : '';
                    if (!window.confirm(`Remove this timed change from the history? Nothing is changed on the switch.${left}`)) return;
                    setNotice(null); remove.mutate(r.id);
                  }}>
                  <Trash2 className="w-3.5 h-3.5" /> Remove
                </button>}
              </div>
            )}
          </div>
        );
      })}
      {lockout && lockoutRow && (
        <LockoutVerdictDialog
          deviceId={lockoutRow.device_id}
          verdict={lockout.verdict}
          confirmPhrase={lockoutRow.device_name || 'confirm'}
          pending={back.isPending}
          onConfirm={() => back.mutate({ id: lockout.id, confirm: true })}
          onCancel={() => setLockout(null)}
        />
      )}
    </div>
  );
  if (!asCard) return list;
  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-blue-500" /> Timed Changes
        </h3>
        <Link to="/timed-changes" className="text-xs text-blue-600 dark:text-blue-400 hover:underline">All timed changes</Link>
      </div>
      {list}
    </div>
  );
}
