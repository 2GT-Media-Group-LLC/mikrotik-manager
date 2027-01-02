import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { format, formatDistanceToNow } from 'date-fns';
import clsx from 'clsx';
import type { MonitorPeriod, MonitorRange, MonitorSubject } from '../../services/api';
import { useMonitor } from '../../hooks/useMonitor';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useRememberedRange } from '../../hooks/useRememberedRange';
import { apiErrorMessage } from '../../utils/apiError';
import { formatSpan } from '../../utils/maintenanceWindows';
import { formatLatency, formatUptime, reasonText, STATE_COLOR, STATE_LABEL, stripSegments } from '../../utils/pingMonitor';
import { chartTooltip } from '../common/chartTooltip';

const RANGES: MonitorRange[] = ['24h', '7d', '30d'];
const RANGE_MS: Record<MonitorRange, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 };

const Dot = ({ color }: { color: string }) => <span className="w-2 h-2 rounded-full flex-shrink-0 inline-block" style={{ background: color }} aria-hidden />;

function Fact({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <div className="text-[11px] text-ink-3">{label}</div>
      <div className="text-sm font-medium text-ink">{children}</div>
    </div>
  );
}

const lasted = (p: MonitorPeriod, now: number) => formatSpan(Math.max(0, (p.ended_at ? Date.parse(p.ended_at) : now) - Date.parse(p.started_at)) / 1000);

/** A monitored node's or client's state, uptime and history (#708). Nothing when it isn't monitored and never was. */
export default function MonitorStatus({ subject }: { subject: MonitorSubject }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [range, setRange] = useRememberedRange<MonitorRange>('ping-monitor', '24h', RANGES);
  const [showAll, setShowAll] = useState(false);
  const { data, error, dataUpdatedAt: now } = useMonitor(subject, range);
  if (error) return <p className="text-xs text-red-600 dark:text-red-400">{apiErrorMessage(error)}</p>;
  const m = data?.monitor;
  const h = data?.history;
  if (!m || !h) return null;

  const from = now - RANGE_MS[range];
  const segments = stripSegments(h.periods, from, now);
  const reason = !m.last_checked_at ? 'The first ping is on its way.'
    : reasonText(m.reason, m.behind) ?? (m.state === 'unknown' ? 'It hasn’t answered so far. MikroMan is still trying.' : null);
  const points = h.samples.filter((s) => s.avg_ms !== null).map((s) => ({ t: Date.parse(s.time), avg: s.avg_ms, max: s.max_ms }));
  const tick = (t: number) => (range === '24h' ? formatTime(new Date(t)) : format(new Date(t), 'MMM d'));
  const shown = showAll ? h.periods : h.periods.slice(0, 5);

  return (
    <div className="space-y-3">
      {m.enabled && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Fact label="State"><span className="inline-flex items-center gap-1.5"><Dot color={STATE_COLOR[m.state]} />{STATE_LABEL[m.state]}</span></Fact>
            <Fact label="Last answer" title={m.last_ok_at ? formatDateTime(m.last_ok_at) : undefined}>
              {m.last_ok_at ? formatDistanceToNow(new Date(m.last_ok_at), { addSuffix: true }) : 'Never'}
            </Fact>
            <Fact label="Latency">{formatLatency(m.latency_ms) ?? '—'}</Fact>
            <Fact label="Address"><span className="font-mono text-xs break-all">{m.address ?? '—'}</span></Fact>
          </div>
          {reason && <p className="text-xs text-ink-2">{reason}</p>}
        </>
      )}

      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex gap-5" title="Time it answered, out of the time that is known. Unknown isn’t counted.">
          <Fact label="Uptime, day">{formatUptime(m.uptime?.day)}</Fact>
          <Fact label="Week">{formatUptime(m.uptime?.week)}</Fact>
          <Fact label="Month">{formatUptime(m.uptime?.month)}</Fact>
        </div>
        <div className="flex gap-1">
          {RANGES.map((r) => (
            <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
              className={clsx('px-2 py-1 text-xs rounded font-medium transition-colors',
                range === r ? 'bg-blue-600 text-white' : 'text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700')}>
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1">
        <div className="flex h-5 rounded overflow-hidden bg-[var(--surface-3)]" role="img"
          aria-label={`The last ${range}: ${h.periods.length ? 'the changes are listed below' : 'nothing yet'}`}>
          {segments.map((s) => (
            <div key={`${s.start}-${s.state}`} style={{ width: `${s.pct}%`, minWidth: s.state === 'offline' ? 2 : 0, background: s.state ? STATE_COLOR[s.state] : 'transparent' }}
              title={s.state ? `${STATE_LABEL[s.state]}, ${formatDateTime(new Date(s.start))} to ${s.end >= now ? 'now' : formatDateTime(new Date(s.end))}` : 'Not monitored'} />
          ))}
        </div>
        <div className="flex items-center justify-between text-[10px] text-ink-3">
          <span>{tick(from)}</span>
          <span className="flex gap-3">
            {(['online', 'offline', 'unknown'] as const).map((s) => <span key={s} className="flex items-center gap-1"><Dot color={STATE_COLOR[s]} />{STATE_LABEL[s]}</span>)}
          </span>
          <span>now</span>
        </div>
      </div>

      {points.length > 1 && (
        <div>
          <div className="text-[11px] text-ink-3 mb-1">Latency, average (ms)</div>
          <div className="h-28">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--line)" vertical={false} />
                <XAxis dataKey="t" type="number" scale="time" domain={[from, now]} tickFormatter={tick} tick={{ fontSize: 10, fill: 'var(--ink-3)' }} minTickGap={40} />
                <YAxis tick={{ fontSize: 10, fill: 'var(--ink-3)' }} width={36} axisLine={false} tickLine={false} />
                <Tooltip {...chartTooltip} labelFormatter={(t) => formatDateTime(new Date(Number(t)))}
                  formatter={(v, _n, item) => [`${formatLatency(Number(v))} (slowest ${formatLatency((item.payload as { max: number | null }).max) ?? '—'})`, 'Average']} />
                <Line dataKey="avg" stroke="var(--accent)" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {h.periods.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-ink-2">History ({h.periods.length})</summary>
          <ul className="mt-2 space-y-1.5">
            {shown.map((p) => (
              <li key={`${p.started_at}-${p.state}`} className="text-xs">
                <span className="inline-flex flex-wrap items-center gap-x-2">
                  <span className="inline-flex items-center gap-1.5 text-ink"><Dot color={STATE_COLOR[p.state]} />{STATE_LABEL[p.state]}</span>
                  <span className="text-ink-2">{formatDateTime(p.started_at)}</span>
                  <span className="text-ink-3">{p.ended_at ? `for ${lasted(p, now)}` : `for ${lasted(p, now)} so far`}</span>
                </span>
                {p.reason && <div className="text-ink-3">{reasonText(p.reason)}</div>}
              </li>
            ))}
          </ul>
          {h.periods.length > 5 && (
            <button type="button" className="mt-1 text-xs text-blue-600 dark:text-blue-400" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show all ${h.periods.length}`}
            </button>
          )}
        </details>
      )}
    </div>
  );
}
