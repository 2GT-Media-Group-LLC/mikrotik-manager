import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, Wrench } from 'lucide-react';
import clsx from 'clsx';
import { maintenanceApi, sitesApi, type MaintenanceWindow } from '../../services/api';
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

const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
const actionClass = clsx(
  'inline-flex min-h-11 items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-xs text-ink-2 hover:bg-surface-3 disabled:opacity-50 md:min-h-8',
  focusClass,
);

/**
 * Pause or resume delivery for the site scope in view. Inline in Operations;
 * `menu` drops the panel down under a toolbar button instead (Topology).
 */
export function QuickMaintenanceControl({ menu = false }: { menu?: boolean }) {
  const canWrite = useCanWrite();
  const scoped = useIsSiteScoped();
  const siteId = useSiteStore((s) => s.currentSiteId);
  const groupId = useSiteStore((s) => s.currentGroupId);
  const qc = useQueryClient();
  const available = canWrite && groupId == null && (!scoped || siteId != null);
  const { data: on, isPending, isError } = useQuick();
  const { data: sites } = useQuery({
    queryKey: ['sites'],
    queryFn: () => sitesApi.list().then((r) => r.data),
    staleTime: 60_000,
    enabled: available && siteId != null,
  });
  const remaining = useRemaining();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);

  // As a menu, a click anywhere else closes it.
  useEffect(() => {
    if (!menu || !open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [menu, open]);

  function closePanel() {
    setOpen(false);
    trigger.current?.focus();
  }

  // The site in view's own, or the all-sites one when that's the view.
  const mine = on?.find((w) => w.site_id === siteId);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['quick-maintenance'] }); };
  const start = useMutation({
    mutationFn: (m: 30 | 60 | 120 | null) => maintenanceApi.startQuick(m),
    onSuccess: refresh,
    meta: { inlineError: true },
  });
  const end = useMutation({
    mutationFn: (id: number) => maintenanceApi.endQuick(id),
    onSuccess: refresh,
    meta: { inlineError: true },
  });

  // Nothing to turn on: a viewer, a group view, or all sites for a site-scoped account.
  if (!available) return null;
  const siteName = sites?.find((site) => site.id === siteId)?.name;
  const where = siteId == null ? 'all sites' : (siteName ?? 'the selected site');
  const error = (start.error ?? end.error) as { response?: { data?: { error?: string } } } | null;
  const saving = start.isPending || end.isPending;

  return (
    <div
      ref={box}
      className={menu ? 'relative' : 'contents'}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        event.stopPropagation();
        closePanel();
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className={menu ? 'btn-secondary flex items-center gap-2' : actionClass}
        title={menu ? 'Pause alerts while you work on the network' : undefined}
      >
        <BellOff aria-hidden="true" className={clsx(menu ? 'size-4' : 'size-3.5', 'shrink-0', mine && 'text-[var(--warn)]')} />
        {mine ? 'Manage alert pause' : 'Pause alerts'}
      </button>
      <div
        id={panelId}
        hidden={!open}
        className={clsx(
          'rounded-lg border border-line bg-surface p-3',
          // On a phone the menu spans the screen under the button.
          menu ? 'z-20 mt-1 shadow-lg max-sm:fixed max-sm:inset-x-4 sm:absolute sm:right-0 sm:w-80' : 'basis-full',
        )}
      >
        {isPending && <p role="status" className="text-sm text-ink-3">Loading maintenance status…</p>}
        {!on && isError && <p role="alert" className="text-sm text-bad">Could not load maintenance status.</p>}
        {on && (
          <>
            <p className="break-words text-sm text-ink-2">
              {mine ? (
                <>Alerts for <strong>{where}</strong> are paused {remaining(mine)}{mine.created_by ? `, turned on by ${mine.created_by}` : ''}.</>
              ) : (
                <>Pause alerts for <strong>{where}</strong></>
              )}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label={mine ? 'Change duration' : 'Pause duration'}>
              {CHOICES.map((choice) => (
                <button
                  key={choice.label}
                  type="button"
                  className={actionClass}
                  disabled={saving}
                  onClick={() => {
                    end.reset();
                    start.mutate(choice.minutes, { onSuccess: closePanel });
                  }}
                >
                  {choice.label}
                </button>
              ))}
              {mine && (
                <button
                  type="button"
                  className={actionClass}
                  disabled={saving}
                  onClick={() => {
                    start.reset();
                    end.mutate(mine.id, { onSuccess: closePanel });
                  }}
                >
                  Turn maintenance off
                </button>
              )}
            </div>
            {error && <p role="alert" className="mt-2 text-sm text-bad">{error.response?.data?.error ?? 'Could not change maintenance.'}</p>}
          </>
        )}
      </div>
    </div>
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
