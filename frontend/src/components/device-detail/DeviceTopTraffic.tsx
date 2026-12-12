import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Users, Network, AppWindow } from 'lucide-react';
import { trafficApi, type TrafficTopClient } from '../../services/api';
import { formatBytes } from '../../utils/formatBytes';
import { useRememberedRange } from '../../hooks/useRememberedRange';

const RANGES = ['1h', '24h', '7d'] as const;

function clientName(c: TrafficTopClient): string {
  if (c.mac === 'unknown') return 'Unattributed (local)';
  if (c.mac === 'other') return 'Other clients';
  return c.custom_name || c.hostname || c.vendor || c.mac;
}

/** One ranked row: name, a bar for its share of the top entry, and its bytes. */
function Row({ name, bytes, max, title, to }: { name: string; bytes: number; max: number; title?: string; to?: string }) {
  const label = <span className="block truncate text-xs leading-4 text-gray-800 dark:text-slate-200" title={title ?? name}>{name}</span>;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 items-center">
      {to ? <Link to={to} className="block min-w-0 hover:underline">{label}</Link> : label}
      <span className="font-mono text-[11px] leading-4 text-gray-500 dark:text-slate-400">{formatBytes(bytes)}</span>
      <span className="col-span-2 h-1 mt-0.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
        <span className="block h-full rounded-full bg-blue-500" style={{ width: `${max > 0 ? Math.max(2, (bytes / max) * 100) : 0}%` }} />
      </span>
    </li>
  );
}

/**
 * Top Clients, Top Protocols and Top Applications on a device page (#524), from NetFlow: what is
 * driving the traffic, at a glance. A router shows its site's traffic; a
 * switch or AP the traffic of the clients connected to it. Hidden when there
 * is none (NetFlow off, or no clients of this device in the period).
 */
export default function DeviceTopTraffic({ deviceId }: { deviceId: number }) {
  const [range, setRange] = useRememberedRange<(typeof RANGES)[number]>('device-top-traffic', '24h', RANGES);
  const { data, isError } = useQuery({
    queryKey: ['device-top-traffic', deviceId, range],
    queryFn: () => trafficApi.device(deviceId, range).then((r) => r.data),
    refetchInterval: 120_000,
    retry: false,
  });
  if (isError || !data || data.totalBytes === 0) return null;
  const topClient = data.clients[0]?.total_bytes ?? 0;
  const topApp = data.apps[0]?.bytes ?? 0;
  const applications = data.applications ?? [];
  const topApplication = applications[0]?.bytes ?? 0;
  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <div>
          <span className="text-sm font-semibold text-gray-900 dark:text-white">Top Traffic</span>
          <span className="ml-2 text-xs text-gray-500 dark:text-slate-400">
            {data.scope === 'site' ? 'this router’s site' : `clients connected here${data.clientCount ? ` (${data.clientCount})` : ''}`}
            {' · '}{formatBytes(data.totalBytes)} in {range}
          </span>
        </div>
        <div className="flex gap-1">
          {RANGES.map((r) => (
            <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}
              className="font-mono text-[11px] px-2 py-0.5 rounded border transition-colors"
              style={{ background: range === r ? 'var(--surface-3)' : 'transparent', color: range === r ? 'var(--ink)' : 'var(--ink-3)', borderColor: 'var(--line)' }}>
              {r}
            </button>
          ))}
        </div>
      </div>
      <div className={applications.length ? 'grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-4' : 'grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4'}>
        <div>
          <div className="flex items-center gap-1.5 mb-2 text-xs font-medium text-gray-500 dark:text-slate-400"><Users className="w-3.5 h-3.5" />Top clients</div>
          <ul className="space-y-2">
            {data.clients.map((c) => (
              <Row key={c.mac} name={clientName(c)} bytes={c.total_bytes} max={topClient}
                title={`${clientName(c)}${c.ip_address ? ` · ${c.ip_address}` : ''} · ↓ ${formatBytes(c.download_bytes)} ↑ ${formatBytes(c.upload_bytes)}`}
                to={c.mac !== 'unknown' && c.mac !== 'other' ? `/clients/${encodeURIComponent(c.mac)}` : undefined} />
            ))}
          </ul>
        </div>
        <div>
          <div className="flex items-center gap-1.5 mb-2 text-xs font-medium text-gray-500 dark:text-slate-400"><Network className="w-3.5 h-3.5" />Top protocols</div>
          <ul className="space-y-2">
            {data.apps.map((a) => <Row key={a.app} name={a.app} bytes={a.bytes} max={topApp} />)}
          </ul>
        </div>
        {/* The services behind the destinations (#524 step 2), best effort. */}
        {applications.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 mb-2 text-xs font-medium text-gray-500 dark:text-slate-400"><AppWindow className="w-3.5 h-3.5" />Top applications</div>
            <ul className="space-y-2">
              {applications.map((a) => (
                <Row key={a.id} name={a.name} bytes={a.bytes} max={topApplication} to="/traffic"
                  title={a.kind === 'owner' ? `${a.name} (who owns the addresses; no application matched)` : a.name} />
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
