import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useState } from 'react';
import { Check, Copy, HardDrive, Loader2 } from 'lucide-react';
import { settingsApi, type StorageInfo } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { formatBytes } from '../../utils/formatBytes';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';

type What = 'sessions' | 'destinations';

const CONFIRM: Record<What, string> = {
  sessions: 'Delete every recorded session, for all sites? This can’t be undone. New sessions are still recorded on routers with Sessions on.',
  destinations: 'Delete the record of where traffic went, for all sites? This can’t be undone. The traffic charts and totals stay.',
};

/** Whether the session log gives its space back by itself, and if not, why. */
export function sessionNote(s: StorageInfo['sessions'], formatDate: (iso: string) => string): string {
  if (s.waiting === 'working') return 'MikroMan is changing the session log to one table per day, in the background. Until that’s done, fewer days don’t give space back.';
  if (!s.byDay) {
    return 'The session log is still one big table from before MikroMan 1.3, so keeping fewer days doesn’t give space back. '
      + (s.waiting === 'no-room' ? 'MikroMan can’t see enough free space to change it over. Clear it once, and from then on it does.' : 'MikroMan looks within the hour whether it can change it over.');
  }
  return 'The session log is kept in one table per day, so keeping fewer days gives its space back within the hour.'
    + (s.oldUntil ? ` Sessions from before the update are still in one table, which goes on ${formatDate(s.oldUntil)}.` : '');
}

/** The query the list comes from, to run by hand. */
function SqlBlock({ sql }: { sql: string }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3">
      <button type="button" className="text-xs text-blue-600 dark:text-blue-400 hover:underline" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide SQL' : 'Show SQL'}
      </button>
      {shown && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-ink-3">This is the query behind the list. It only reads, so you can run it in <code className="font-mono">psql</code> yourself.</p>
          <pre className="p-3 rounded bg-gray-50 dark:bg-slate-800 font-mono text-xs text-ink-2 overflow-x-auto" tabIndex={0}>{sql}</pre>
          <button type="button" className="btn-secondary flex items-center gap-1.5 text-xs"
            onClick={() => { void navigator.clipboard?.writeText(sql).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}{copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * How full the disk is and what takes the room, with a way to empty the two
 * tables that can fill it (#771). A lower retention deletes rows, but the
 * database keeps their space; emptying the table gives it back. The session
 * log is kept by day, and does give it back.
 */
export default function StorageCard({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { formatDateTime } = useDateTimeFormat();
  const { data, isLoading, error } = useQuery({
    queryKey: ['storage'], queryFn: () => settingsApi.storage().then((r) => r.data), refetchInterval: 60_000,
  });
  const clear = useMutation({
    mutationFn: (what: What) => settingsApi.clearStorage(what).then((r) => r.data),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['storage'] }); },
  });
  const disk = data?.disk;
  const level = !disk ? '' : data.paused || disk.usedPercent >= 95 ? 'bg-red-500' : disk.usedPercent >= 90 ? 'bg-amber-500' : 'bg-blue-500';

  return (
    <div className="settings-section">
      <div className="flex items-center gap-2 mb-1">
        <HardDrive className="w-4 h-4 text-blue-500" />
        <h3 className="font-semibold text-ink">Storage</h3>
      </div>
      {isLoading && <p className="text-sm text-ink-3">Loading…</p>}
      {error && <p className="text-sm text-bad" role="alert">{apiErrorMessage(error, 'Couldn’t read the storage')}</p>}
      {data && (
        <>
          {disk && (
            <div className="my-3">
              <div className="flex flex-wrap justify-between gap-x-4 text-sm text-ink-2 mb-1">
                <span>Disk {disk.usedPercent}% full</span>
                <span>{formatBytes(disk.free)} free of {formatBytes(disk.total)}</span>
              </div>
              <div className="h-2 rounded-full bg-gray-200 dark:bg-slate-700 overflow-hidden">
                <div className={clsx('h-full', level)} style={{ width: `${Math.min(100, disk.usedPercent)}%` }} />
              </div>
            </div>
          )}
          {data.paused && (
            <p className="text-sm text-bad my-3" role="alert">
              The disk is nearly full, so sessions and traffic destinations aren&apos;t being recorded. They start again
              by themselves once there&apos;s room.
            </p>
          )}
          <p className="text-xs text-ink-3 mb-3">
            The database takes {formatBytes(data.databaseBytes)}. Lowering a retention below deletes old rows, but the
            database keeps their space for new ones. Clear gives it back to the disk right away.
          </p>
          <p className="text-xs text-ink-3 mb-3">{sessionNote(data.sessions, (d) => formatDateTime(d, { hour: undefined, minute: undefined }))}</p>
          <ul className="divide-y divide-gray-100 dark:divide-slate-700">
            {data.tables.map((t) => (
              <li key={t.table} className="flex items-center justify-between gap-4 py-2">
                <div className="min-w-0">
                  <div className="text-sm text-ink-2">{t.name}</div>
                  <div className="text-xs text-ink-3">{formatBytes(t.bytes)}{t.rows > 0 && `, about ${t.rows.toLocaleString()} rows`}</div>
                </div>
                {t.clear && isAdmin && (
                  <button
                    type="button"
                    className="btn-secondary text-sm flex items-center gap-2"
                    aria-label={`Clear ${t.name}`}
                    disabled={clear.isPending}
                    onClick={() => { if (confirm(CONFIRM[t.clear!])) clear.mutate(t.clear!); }}
                  >
                    {clear.isPending && clear.variables === t.clear && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Clear
                  </button>
                )}
              </li>
            ))}
          </ul>
          <SqlBlock sql={data.sql} />
          {clear.isSuccess && <p className="text-sm text-ink-2 mt-2" role="status">Cleared: {formatBytes(clear.data.freed)} freed.</p>}
          {clear.isError && <p className="text-sm text-bad mt-2" role="alert">{apiErrorMessage(clear.error, 'Couldn’t clear it')}</p>}
        </>
      )}
    </div>
  );
}
