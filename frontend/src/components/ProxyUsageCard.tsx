import { useState } from 'react';
import { useRememberedRange } from '../hooks/useRememberedRange';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { proxyApi } from '../services/api';
import SegmentedControl from './dashboard/SegmentedControl';

type By = 'client' | 'user' | 'destination' | 'denied';

const TABS: { id: By; label: string; peers: string }[] = [
  { id: 'client', label: 'Clients', peers: 'sites' },
  { id: 'user', label: 'Users', peers: 'clients' },
  { id: 'destination', label: 'Destinations', peers: 'clients' },
  { id: 'denied', label: 'Denied', peers: 'ports' },
];
const RANGES = ['1h', '24h', '7d', '30d'] as const;

const formatBytes = (b: number) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB`
    : b >= 1e3 ? `${(b / 1e3).toFixed(0)} KB` : `${b} B`;

export default function ProxyUsageCard() {
  const [by, setBy] = useState<By>('client');
  const [range, setRange] = useRememberedRange<(typeof RANGES)[number]>('proxy-usage', '24h', RANGES);
  const [instance, setInstance] = useState('');

  const { data: sources = [] } = useQuery({
    queryKey: ['proxy-sources'],
    queryFn: () => proxyApi.sources().then(r => r.data),
    refetchInterval: 300_000,
  });

  const [source, port] = instance ? instance.split('|') : ['', ''];
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['proxy-top', by, range, instance],
    queryFn: () => proxyApi.top({
      by, range, limit: 10,
      source: source || undefined, port: port ? Number(port) : undefined,
    }).then(r => r.data),
    // Starts alongside /sources instead of waiting for it, so the card takes as long as
    // the slower of the two rather than their sum. It only keeps polling once proxies exist.
    refetchInterval: sources.length > 0 ? 60_000 : false,
    placeholderData: keepPreviousData,
  });

  if (sources.length === 0) return null;

  const isDenied = by === 'denied';
  const max = rows[0]?.requests ?? 1;
  const peersLabel = TABS.find(t => t.id === by)!.peers;
  const instances = Array.from(new Map(
    sources.map(s => [`${s.source}|${s.proxy_port ?? ''}`, s]),
  ).values());

  return (
    <section className="card px-5 pb-5 pt-3">
      <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="text-[13px] font-semibold text-ink">Proxy Usage</h2>
        <div className="flex flex-wrap items-center gap-3">
          {instances.length > 1 && (
            <select value={instance} onChange={e => setInstance(e.target.value)} aria-label="Proxy" className="input w-auto py-1 text-xs">
              <option value="">All proxies</option>
              {instances.map(s => (
                <option key={`${s.source}|${s.proxy_port}`} value={`${s.source}|${s.proxy_port ?? ''}`}>
                  {s.source}{s.proxy_port ? `:${s.proxy_port}` : ''} ({s.proxy_type})
                </option>
              ))}
            </select>
          )}
          <SegmentedControl label="Group by" options={TABS.map(t => ({ value: t.id, label: t.label }))} value={by} onChange={setBy} />
          <SegmentedControl label="Time range" options={RANGES.map(r => ({ value: r, label: r }))} value={range} onChange={setRange} />
        </div>
      </div>

      {rows.length > 0 ? (
        <ol className="-mx-2">
          {rows.map(r => (
            <li key={r.key}>
              <Link to={`/events?search=${encodeURIComponent(r.key)}`} title={`Search events for ${r.key}`}
                className="block rounded-md px-2 py-2 hover:bg-surface-2 focus-visible:-outline-offset-2">
                <span className="flex flex-wrap items-baseline justify-between gap-x-4 text-[13px]">
                  <span className="min-w-0 truncate text-ink">{r.key}</span>
                  <span className="flex flex-wrap gap-x-4 text-xs text-ink-3 num-tab">
                    <span className="text-ink-2">{r.requests.toLocaleString()} requests</span>
                    {!isDenied && <span>{formatBytes(r.bytes_in + r.bytes_out)}</span>}
                    <span>{r.distinct_peers} {peersLabel}</span>
                    <span>{formatDistanceToNow(new Date(r.last_seen), { addSuffix: true })}</span>
                  </span>
                </span>
                <span className="mt-1.5 block h-2" aria-hidden="true">
                  <span className="block h-full min-w-0.5 rounded-r" style={{
                    width: `${(r.requests / max) * 100}%`,
                    background: isDenied ? 'var(--warn)' : 'var(--accent)',
                  }} />
                </span>
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <div className="flex min-h-20 items-center justify-center text-[13px] text-ink-3">
          {isLoading ? 'Loading…' : 'No proxy activity in this range'}
        </div>
      )}
    </section>
  );
}
