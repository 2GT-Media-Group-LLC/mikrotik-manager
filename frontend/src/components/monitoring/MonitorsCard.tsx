import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { monitorsApi, type MonitorInfo } from '../../services/api';
import { formatLatency, formatUptime, reasonText, STATE_COLOR, STATE_LABEL } from '../../utils/pingMonitor';

const ROWS = 6;

/** What a row says on its right: how fast, or since when not. */
function detail(m: MonitorInfo): string {
  if (m.state === 'online') return formatLatency(m.latency_ms) ?? 'Online';
  if (m.state === 'offline') return m.last_ok_at ? `last answer ${formatDistanceToNow(new Date(m.last_ok_at), { addSuffix: true })}` : 'never answered';
  return m.last_checked_at ? 'Unknown' : 'not checked yet';
}

/** Monitored map nodes and clients on the dashboard (#708), offline first. Nothing while there are none. */
export default function MonitorsCard() {
  const [all, setAll] = useState(false);
  const { data } = useQuery({ queryKey: ['monitors', 'list'], queryFn: () => monitorsApi.list().then((r) => r.data.monitors), refetchInterval: 30_000 });
  if (!data?.length) return null;
  const count = (s: MonitorInfo['state']) => data.filter((m) => m.state === s).length;
  const shown = all ? data : data.slice(0, ROWS);
  return (
    <div className="card" style={{ padding: '16px 18px' }}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2 className="text-[13px] font-semibold text-ink">Ping Monitoring</h2>
        <div className="flex gap-3 text-[11.5px] text-ink-2">
          {(['online', 'offline', 'unknown'] as const).filter((s) => s === 'online' || count(s) > 0).map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full" style={{ background: STATE_COLOR[s] }} aria-hidden />{count(s)} {STATE_LABEL[s].toLowerCase()}
            </span>
          ))}
        </div>
      </div>
      <ul className="grid gap-x-6 grid-cols-1 md:grid-cols-2">
        {shown.map((m) => (
          <li key={m.id}>
            <Link to={m.client_mac ? `/clients/${encodeURIComponent(m.client_mac)}` : '/topology'} title={reasonText(m.reason, m.behind) ?? undefined}
              className="flex items-center gap-2.5 py-1.5 px-1 rounded text-[12.5px] hover:bg-[var(--surface-3)]">
              <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: STATE_COLOR[m.state] }} aria-hidden />
              <span className="sr-only">{STATE_LABEL[m.state]}:</span>
              <span className="min-w-0 flex-1 truncate text-ink">{m.name}</span>
              <span className="text-[11px] text-ink-3 truncate">{detail(m)}</span>
              <span className="mono text-[11px] text-ink-3 w-[52px] text-right flex-shrink-0" title="Uptime over the last week">{formatUptime(m.uptime?.week)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {data.length > ROWS && (
        <button type="button" className="mt-1 px-1 text-[11.5px]" style={{ color: 'var(--accent)' }} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${data.length}`}
        </button>
      )}
    </div>
  );
}
