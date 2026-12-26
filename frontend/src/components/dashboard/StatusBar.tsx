import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { MetricsSummary } from '../../types';
import { fleetStatus } from '../../utils/fleetStatus';
import StatusDot from './StatusDot';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function Stat({ label, value, sub, title, compact }: { label: string; value: ReactNode; sub?: ReactNode; title?: string; compact?: boolean }) {
  if (compact) {
    return (
      <div className="flex items-baseline gap-1.5 whitespace-nowrap text-xs" title={title}>
        <dt className="text-ink-3">{label}</dt>
        <dd className="text-[13px] font-semibold text-ink num-tab">{value}</dd>
        {sub && <dd className="text-ink-2">{sub}</dd>}
      </div>
    );
  }
  return (
    <div className="min-w-0" title={title}>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="mt-1 text-xl font-semibold leading-none text-ink num-tab">{value}</dd>
      <dd className="mt-1.5 min-h-4 text-xs leading-4 text-ink-2">{sub}</dd>
    </div>
  );
}

/** What's wrong, then the numbers. Both dashboard views open with it; `compact` puts it on one line. */
export default function StatusBar({ summary, wireless, compact }: { summary?: MetricsSummary; wireless?: number; compact?: boolean }) {
  const status = fleetStatus(summary?.devices);
  const { critical = 0, warning = 0 } = summary?.alerts ?? {};
  const { online = 0, total = 0 } = summary?.devices ?? {};
  const availability = summary?.availability;
  const excluded = availability?.intermittentExcluded ?? 0;
  const reboots = availability?.reboots30d ?? 0;
  const warnings = <Link className="inline-block hover:underline [@media(pointer:coarse)]:-my-3.5 [@media(pointer:coarse)]:py-3.5" to="/events?severity=warning">{plural(warning, 'warning')}</Link>;

  return (
    <div className={`card flex flex-wrap items-center justify-between gap-x-10 ${compact ? 'gap-y-2 px-5 py-3' : 'gap-y-5 p-5'}`}>
      <div className="flex items-center gap-3">
        <StatusDot healthy={status.tone === 'good'} color={status.tone === 'warn' ? 'var(--bad)' : 'var(--ink-4)'} size={10} />
        <p className={`font-semibold leading-tight text-ink ${compact ? 'text-base' : 'text-xl'}`}>{status.sentence}</p>
      </div>
      <dl className={compact ? 'flex flex-wrap items-baseline gap-x-6 gap-y-1.5' : 'grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4'}>
        <Stat compact={compact} label="Devices online" value={summary ? `${online} of ${total}` : '—'}
          sub={!compact && total > 0 && (
            <span className="mt-1 block h-1.5 w-24 overflow-hidden rounded-full bg-surface-3">
              <span className="block h-full rounded-full" style={{
                width: `${(online / total) * 100}%`,
                background: online === total ? 'var(--good)' : online / total > 0.5 ? 'var(--warn)' : 'var(--bad)',
              }} />
            </span>
          )} />
        <Stat compact={compact} label="Clients" value={summary?.clients.active ?? '—'} sub={wireless != null && `${wireless} wireless`} />
        <Stat compact={compact} label="Alerts 24h"
          value={!summary ? '—' : critical > 0
            ? <Link className="inline-block text-bad hover:underline [@media(pointer:coarse)]:-my-3.5 [@media(pointer:coarse)]:py-3.5" to="/events?severity=error">{critical} critical</Link>
            : warning > 0 ? warnings : 'None'}
          sub={critical > 0 && warning > 0 && warnings} />
        {/* Availability, not time since boot (#326), with the reboots the polls
            were too slow to see as outages. Rounded down: 99.98% isn't 100%. */}
        <Stat compact={compact} label="Availability 30d"
          title={`How often your devices could be reached.${excluded > 0 ? ` Leaves out ${plural(excluded, 'device')} expected to go offline.` : ''}`}
          value={availability ? `${(Math.floor(availability.fleetUptimePct30d * 10) / 10).toFixed(1)}%` : '—'}
          sub={reboots > 0 && plural(reboots, 'reboot')} />
      </dl>
    </div>
  );
}
