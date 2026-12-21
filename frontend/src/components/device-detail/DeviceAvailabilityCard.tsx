import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import type { DeviceAvailability } from '../../types';
import { formatSpan, outageCounting, outagePlannedNote } from '../../utils/maintenanceWindows';

/**
 * The device's 30-day availability, with its outages (#674). Planned downtime
 * (a maintenance window, or a reboot or upgrade MikroMan ran) isn't counted
 * in the figure, and the history says so beside each one.
 */
export default function DeviceAvailabilityCard({ availability, reboots30d, lastRebootAt }: {
  availability: DeviceAvailability | undefined;
  reboots30d: number;
  lastRebootAt: string | null | undefined;
}) {
  const { formatDateTime } = useDateTimeFormat();
  const [showAll, setShowAll] = useState(false);
  // Whole class names, so Tailwind finds them.
  const pctColor = (pct: number, kind: 'text' | 'bg') => (kind === 'text'
    ? (pct >= 99 ? 'text-green-500' : pct >= 95 ? 'text-yellow-500' : 'text-red-500')
    : (pct >= 99 ? 'bg-green-500' : pct >= 95 ? 'bg-yellow-500' : 'bg-red-500'));
  const outages = availability?.outages ?? [];
  const shown = showAll ? outages : outages.slice(0, 5);

  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 mb-3">
        <ShieldCheck className="w-4 h-4 text-blue-500" />
        <span className="text-sm font-semibold text-gray-900 dark:text-white">30-Day Availability</span>
      </div>
      {availability ? (
        <>
          <div className="flex flex-wrap gap-6">
            <div>
              <div className={clsx('text-3xl font-bold', pctColor(availability.uptimePct, 'text'))}>
                {availability.uptimePct.toFixed(2)}%
              </div>
              <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5"
                   title="Share of the last 30 days the manager could reach this device, leaving out planned downtime">Availability</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-gray-900 dark:text-white">{availability.totalOutages}</div>
              <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Outages</div>
            </div>
            {(availability.plannedOutages ?? 0) > 0 || (availability.plannedOutageSec ?? 0) > 0 ? (
              <div title="Outages in a maintenance window, or during a reboot or upgrade MikroMan ran. Not counted in the availability.">
                <div className="text-2xl font-bold text-gray-900 dark:text-white">{formatSpan(availability.plannedOutageSec ?? 0)}</div>
                <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Planned, not counted</div>
              </div>
            ) : null}
            {/* Reboots, seen from the uptime counter: one quicker than a poll never shows as an outage (#326). */}
            <div title={lastRebootAt ? `Last: ${formatDateTime(lastRebootAt)}` : 'Counted from the device’s uptime, including reboots too quick to show as outages'}>
              <div className="text-2xl font-bold text-gray-900 dark:text-white">{reboots30d}</div>
              <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Reboots</div>
            </div>
            {availability.longestOutageSec > 0 && (
              <div>
                <div className="text-2xl font-bold text-gray-900 dark:text-white">
                  {availability.longestOutageSec < 60
                    ? `${availability.longestOutageSec}s`
                    : availability.longestOutageSec < 3600
                    ? `${Math.round(availability.longestOutageSec / 60)}m`
                    : `${(availability.longestOutageSec / 3600).toFixed(1)}h`}
                </div>
                <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Longest outage</div>
              </div>
            )}
            <div className="flex-1 min-w-[120px] self-center">
              <div className="h-2 bg-gray-200 dark:bg-slate-600 rounded-full overflow-hidden">
                <div className={clsx('h-full rounded-full transition-all', pctColor(availability.uptimePct, 'bg'))}
                     style={{ width: `${availability.uptimePct}%` }} />
              </div>
            </div>
          </div>

          {outages.length > 0 && (
            <details className="mt-3 border-t border-line-soft pt-2">
              <summary className="cursor-pointer text-xs text-ink-2">Outage history ({outages.length})</summary>
              <ul className="mt-2 space-y-1.5">
                {shown.map((o) => {
                  const counting = outageCounting(o);
                  const note = outagePlannedNote(o);
                  return (
                    <li key={o.id} className="text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-ink">{formatDateTime(o.went_offline_at)}</span>
                        <span className="text-ink-3">
                          {o.came_back_online_at
                            ? `down ${formatSpan((new Date(o.came_back_online_at).getTime() - new Date(o.went_offline_at).getTime()) / 1000)}`
                            : 'still down'}
                        </span>
                        {counting.kind !== 'counted' && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-300">
                            {counting.kind === 'planned' ? 'Planned' : 'Partly planned'}
                          </span>
                        )}
                      </div>
                      {note && <div className="text-ink-3">{note}</div>}
                    </li>
                  );
                })}
              </ul>
              {outages.length > 5 && (
                <button type="button" className="mt-1 text-xs text-blue-600" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Show fewer' : `Show all ${outages.length}`}
                </button>
              )}
            </details>
          )}
        </>
      ) : (
        <div className="text-sm text-gray-400 dark:text-slate-500">No availability data yet</div>
      )}
    </div>
  );
}
