import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import clsx from 'clsx';
import { maintenanceApi, type MaintenanceWindow } from '../../services/api';
import { useSiteStore } from '../../store/siteStore';
import { useCanWrite, useIsSiteScoped } from '../../hooks/useCanWrite';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';

/**
 * Quick maintenance (D589): pause the alerts of the site in view with one
 * click, for 30 minutes, 1 or 2 hours, or until turned off. A maintenance
 * window underneath, so everything that respects windows (alerts, "site went
 * quiet", offline alerts) respects this too.
 */

const CHOICES: { minutes: 30 | 60 | 120 | null; label: string }[] = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: null, label: 'Until I turn it off' },
];

/** More than ten years away: turned on "until I turn it off". */
const untilOff = (w: MaintenanceWindow) => new Date(w.end_at).getTime() - Date.now() > 10 * 365 * 86_400_000;

function useQuick() {
  const siteId = useSiteStore((s) => s.currentSiteId);
  const groupId = useSiteStore((s) => s.currentGroupId);
  return useQuery({
    queryKey: ['quick-maintenance', siteId, groupId],
    queryFn: () => maintenanceApi.quick().then((r) => r.data),
    refetchInterval: 60_000,
  });
}

function useRemaining() {
  const { formatTime, formatDateTime } = useDateTimeFormat();
  return (w: MaintenanceWindow): string => {
    if (untilOff(w)) return 'until turned off';
    const end = new Date(w.end_at);
    const sameDay = end.toDateString() === new Date().toDateString();
    return `until ${sameDay ? formatTime(end) : formatDateTime(end)}`;
  };
}

/** The top bar's button: on/off and how long, for the site in view. */
export function QuickMaintenanceButton() {
  const canWrite = useCanWrite();
  const scoped = useIsSiteScoped();
  const siteId = useSiteStore((s) => s.currentSiteId);
  const groupId = useSiteStore((s) => s.currentGroupId);
  const qc = useQueryClient();
  const { data: on = [] } = useQuick();
  const remaining = useRemaining();
  const menu = useRef<HTMLDetailsElement>(null);
  // The site in view's own, or the all-sites one when that's the view.
  const mine = on.find((w) => w.site_id === siteId) ?? null;
  const done = () => { menu.current?.removeAttribute('open'); void qc.invalidateQueries({ queryKey: ['quick-maintenance'] }); };
  const start = useMutation({ mutationFn: (m: 30 | 60 | 120 | null) => maintenanceApi.startQuick(m), onSuccess: done });
  const end = useMutation({ mutationFn: (id: number) => maintenanceApi.endQuick(id), onSuccess: done });

  // Nothing to turn on: a viewer, a group view, or all sites for a site-scoped account.
  if (!canWrite || groupId != null || (scoped && siteId == null)) return null;
  const where = siteId == null ? 'all sites' : 'this site';
  const error = (start.error ?? end.error) as { response?: { data?: { error?: string } } } | null;

  return (
    <details ref={menu} className="relative"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) menu.current?.removeAttribute('open'); }}
      onKeyDown={(e) => { if (e.key === 'Escape') menu.current?.removeAttribute('open'); }}>
      <summary
        // Labelled when off too, outlined, so it's found among the icons (D589).
        className={clsx(
          'flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md border px-2.5 text-[13px] font-medium sm:min-h-9 [&::-webkit-details-marker]:hidden',
          'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]',
          mine
            ? 'border-transparent bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-900/40 dark:text-amber-100'
            : 'border-[var(--line)] text-[var(--ink-2)] hover:bg-[var(--surface-2)]',
        )}
        title={mine ? `Maintenance is on for ${where}, ${remaining(mine)}` : `Maintenance: pause alerts for ${where}`}
        aria-label={mine ? `Maintenance is on for ${where}` : `Maintenance: pause alerts for ${where}`}
      >
        <Wrench className="h-4 w-4" />
        <span className="hidden sm:inline">Maintenance</span>
      </summary>
      <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-1.5 shadow-lg">
        {mine ? (
          <>
            <p className="px-2.5 py-1.5 text-xs text-[var(--ink-3)]">
              Alerts for {where} are paused {remaining(mine)}{mine.created_by ? `, turned on by ${mine.created_by}` : ''}.
            </p>
            <button type="button" onClick={() => end.mutate(mine.id)} disabled={end.isPending}
              className="flex min-h-10 w-full items-center rounded-md px-2.5 text-start text-sm font-medium text-[var(--ink-2)] hover:bg-[var(--surface-2)]">
              Turn maintenance off
            </button>
            <p className="px-2.5 pb-1 pt-2 text-xs text-[var(--ink-3)]">Change how long:</p>
          </>
        ) : (
          <p className="px-2.5 py-1.5 text-xs text-[var(--ink-3)]">Pause alerts for {where}:</p>
        )}
        {CHOICES.map((c) => (
          <button key={c.label} type="button" onClick={() => start.mutate(c.minutes)} disabled={start.isPending}
            className="flex min-h-10 w-full items-center rounded-md px-2.5 text-start text-sm text-[var(--ink-2)] hover:bg-[var(--surface-2)]">
            {c.label}
          </button>
        ))}
        {error && <p className="px-2.5 py-1.5 text-xs text-[var(--bad)]">{error.response?.data?.error ?? 'That didn’t work.'}</p>}
      </div>
    </details>
  );
}

/** A line under the top bar while maintenance is on, for everyone. */
export function QuickMaintenanceBanner() {
  const { data: on = [] } = useQuick();
  const remaining = useRemaining();
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const end = useMutation({
    mutationFn: (id: number) => maintenanceApi.endQuick(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['quick-maintenance'] }),
  });
  if (!on.length) return null;
  return (
    <>
      {on.map((w) => (
        <div key={w.id} role="status"
          className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100">
          <Wrench className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="font-semibold">Maintenance is on</span> for {w.site_id == null ? 'all sites' : (w.site_name ?? 'a site')}:
            {' '}alerts are paused {remaining(w)}{w.created_by ? ` (turned on by ${w.created_by})` : ''}.
          </span>
          {canWrite && (
            <button type="button" onClick={() => end.mutate(w.id)} disabled={end.isPending}
              className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40">
              Turn off
            </button>
          )}
        </div>
      ))}
    </>
  );
}
