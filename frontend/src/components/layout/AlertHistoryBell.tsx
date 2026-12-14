import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowRight, Bell } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { alertsApi, type AlertHistoryEntry } from '../../services/api';

const historyUrl = '/settings?tab=alerting#alert-history';
const previewLimit = 10;

export default function AlertHistoryBell({ supportsPopover }: { supportsPopover: boolean }) {
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const { formatDateTime } = useDateTimeFormat();
  const history = useQuery({
    queryKey: ['alert-history', previewLimit],
    queryFn: () => alertsApi.getHistory(previewLimit).then((response) => response.data),
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  const icon = <Bell aria-hidden="true" className="size-4" />;

  if (!supportsPopover) {
    return <Link to={historyUrl} className="topbar-utility" aria-label="Notifications" title="Notifications">{icon}</Link>;
  }

  return (
    <>
      <button
        type="button"
        className="topbar-utility topbar-alerts-trigger"
        aria-label="Notifications"
        aria-controls={panelId}
        aria-expanded={open}
        popoverTarget={panelId}
        title="Notifications"
      >
        {icon}
      </button>
      <div
        ref={panel}
        id={panelId}
        popover="auto"
        role="region"
        aria-labelledby={`${panelId}-heading`}
        className="topbar-alerts-panel"
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        <h2 ref={heading} id={`${panelId}-heading`} tabIndex={-1} className="px-4 py-3 text-sm font-semibold text-ink">
          Notifications
        </h2>

        {history.isPending ? (
          <div role="status" className="border-t border-line-soft px-4 py-4">
            <span className="sr-only">Loading alert history…</span>
            <div aria-hidden="true" className="mb-2 h-3 w-3/4 rounded bg-surface-2" />
            <div aria-hidden="true" className="h-2.5 w-2/5 rounded bg-surface-2" />
          </div>
        ) : history.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2">
            <p role="alert" className="text-sm text-ink-2">Could not load alert history.</p>
            <button
              type="button"
              className="btn-secondary min-h-11"
              onClick={() => {
                heading.current?.focus();
                void history.refetch();
              }}
            >
              Try again
            </button>
          </div>
        ) : history.data.length === 0 ? (
          <p role="status" className="border-t border-line-soft px-4 py-4 text-sm text-ink-2">
            No alert deliveries recorded yet.
          </p>
        ) : (
          <ul
            tabIndex={0}
            aria-label="Recent alert deliveries"
            className="topbar-alerts-list min-h-0 divide-y divide-line-soft overflow-y-auto overscroll-contain border-t border-line-soft"
          >
            {history.data.map((entry) => (
              <AlertHistoryRow key={entry.id} entry={entry} formattedTime={formatDateTime(entry.sent_at)} />
            ))}
          </ul>
        )}

        <Link
          to={historyUrl}
          onClick={() => panel.current?.hidePopover()}
          className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-t border-line-soft px-4 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink"
        >
          View alert history
          <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
        </Link>
      </div>
    </>
  );
}

function AlertHistoryRow({ entry, formattedTime }: { entry: AlertHistoryEntry; formattedTime: string }) {
  const messageId = useId();
  const message = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const element = message.current;
    if (!element) return;

    const measure = () => {
      if (element.clientHeight === 0) return;
      // The full scroll height is available even when the preview is clamped.
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      setOverflows(element.scrollHeight > Math.ceil(lineHeight * 2) + 1);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [entry.message]);

  return (
    <li className="px-4 py-2.5">
      <p ref={message} id={messageId} className={clsx('text-sm leading-5 text-ink', !expanded && 'line-clamp-2')}>
        {entry.message}
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs leading-4 text-ink-3">
          {entry.device_name && <span className="font-medium text-ink-2">{entry.device_name}</span>}
          <time className="tabular-nums" dateTime={entry.sent_at}>{formattedTime}</time>
        </p>
        {(overflows || expanded) && (
          <button
            type="button"
            aria-controls={messageId}
            aria-expanded={expanded}
            className="min-h-11 shrink-0 rounded px-1 text-xs font-medium text-ink-2 underline underline-offset-2 hover:text-ink sm:min-h-6"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
    </li>
  );
}
