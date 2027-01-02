import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, keepPreviousData } from '@tanstack/react-query';
import { ArrowRightLeft, Download, RefreshCw, Search } from 'lucide-react';
import clsx from 'clsx';

import { devicesApi, sessionsApi } from '../services/api';
import type { NetflowSession, SessionEndReason, SessionFilters, SessionList } from '../services/api';
import DevicePicker from '../components/common/DevicePicker';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { formatBytes } from '../utils/firewallSummary';
import { sessionsUrlFilters } from '../utils/destinationLinks';
import { customWindow } from '../utils/sessionRange';
import { blobErrorMessage, saveBlob } from '../utils/saveBlob';

const PAGE_SIZE = 100;

/** A search's filters, as typed (draft) or as last run (applied). */
interface SearchFilters {
  address: string; peer: string; port: string; deviceId: string; protocol: string; reason: string;
  range: string; customFrom: string; customTo: string;
}

const RANGES: Record<string, { label: string; ms: number }> = {
  '1h': { label: 'Last hour', ms: 3_600_000 },
  '24h': { label: 'Last 24 hours', ms: 86_400_000 },
  '7d': { label: 'Last 7 days', ms: 7 * 86_400_000 },
};

const PROTOCOL_NAMES: Record<number, string> = { 1: 'ICMP', 6: 'TCP', 17: 'UDP', 47: 'GRE', 50: 'ESP', 58: 'ICMPv6' };

export const REASONS: Record<SessionEndReason, { label: string; title: string; cls: string }> = {
  fin: { label: 'Closed', title: 'TCP FIN: the connection closed normally', cls: 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400' },
  'reset-client': { label: 'Reset by client', title: 'TCP RST from the client', cls: 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400' },
  'reset-server': { label: 'Reset by server', title: 'TCP RST from the server', cls: 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400' },
  'no-reply': { label: 'No reply', title: 'Traffic one way only: nothing came back (or it is broadcast)', cls: 'bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-slate-300' },
  'aged-out': { label: 'Aged out', title: 'Went quiet without a close: idle timeout, or a long connection still open', cls: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400' },
};

/** TCP flags as letters, the way tcpdump and most firewalls write them. */
export function tcpFlags(f: number | null): string {
  if (f == null) return '';
  return [[0x02, 'S'], [0x10, 'A'], [0x08, 'P'], [0x01, 'F'], [0x04, 'R'], [0x20, 'U']]
    .filter(([bit]) => f & (bit as number)).map(([, l]) => l).join('') || '·';
}

function hostPort(addr: string, port: number | null, protocol: number): string {
  if (port == null || protocol === 1 || protocol === 58) return addr;
  return addr.includes(':') ? `[${addr}]:${port}` : `${addr}:${port}`;
}

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export default function SessionsPage() {
  const { formatDateTime } = useDateTimeFormat();
  const [urlParams] = useSearchParams();
  // Filters a link can set: an address, the other end (a client's
  // destination, #649), a port, a device and a time window.
  const [fromUrl] = useState(() => sessionsUrlFilters(urlParams));
  const [address, setAddress] = useState(fromUrl.address);
  const [peer, setPeer] = useState(fromUrl.peer);
  const [port, setPort] = useState(fromUrl.port);
  const [deviceId, setDeviceId] = useState(fromUrl.device);
  const [protocol, setProtocol] = useState('');
  const [reason, setReason] = useState('');
  // 'window': the window from the link, until another range is picked.
  const [range, setRange] = useState(fromUrl.window ? 'window' : '24h');
  const [page, setPage] = useState(0);
  // A range of your own (#666): start and end as local date/times.
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const custom = range === 'custom' ? customWindow(customFrom, customTo) : null;
  const customError = range === 'custom' && customFrom && !custom ? 'The end has to be after the start.' : '';

  // The filters above are a draft: a search runs when you press Search or
  // Enter, not on every change, so setting several filters over a long range
  // doesn't start a query for each (#684). A link's filters run at once.
  const draft: SearchFilters = {
    address: address.trim(), peer: peer.trim(), port: port.trim(), deviceId, protocol, reason, range, customFrom, customTo,
  };
  const [applied, setApplied] = useState<SearchFilters>(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied);
  // Unchanged filters: Search runs the same search again.
  const search = () => { if (!dirty) { void refetch(); return; } setApplied(draft); setPage(0); exporting.reset(); };
  const linkWindow = applied.range === 'window' ? fromUrl.window : null;
  const appliedCustom = applied.range === 'custom' ? customWindow(applied.customFrom, applied.customTo) : null;
  // Off for looking back through history; remembered between visits.
  const [autoRefresh, setAutoRefresh] = useState(() => localStorage.getItem('sessions:auto-refresh') !== 'off');
  const toggleAutoRefresh = (on: boolean) => {
    setAutoRefresh(on);
    localStorage.setItem('sessions:auto-refresh', on ? 'on' : 'off');
  };

  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then((r) => r.data),
  });

  // The filters as last searched with, and the name the server gave that
  // search (#751): later pages and the export read its matches, so they start
  // at once and nothing moves between them until the search runs again.
  const searched = useRef<{ filters: SearchFilters; search: string | null } | null>(null);
  const paramsFor = (f: SearchFilters): SessionFilters => ({
    since: linkWindow ? linkWindow.since : appliedCustom ? appliedCustom.since : new Date(Date.now() - (RANGES[f.range] ?? RANGES['24h']).ms).toISOString(),
    until: (linkWindow ? linkWindow.until : appliedCustom?.until) ?? undefined,
    address: f.address || undefined,
    peer: f.peer || undefined,
    port: f.port || undefined,
    deviceId: f.deviceId ? Number(f.deviceId) : undefined,
    protocol: f.protocol || undefined,
    reason: f.reason || undefined,
  });

  // The search: its first page, and what the other pages need to ask for.
  const first = useQuery<SessionList & { params: SessionFilters }>({
    queryKey: ['sessions', applied],
    enabled: applied.range !== 'custom' || appliedCustom !== null,
    // The signal stops a search on the server when it's changed or the page is left.
    queryFn: async ({ signal }) => {
      const params = paramsFor(applied);
      const again = searched.current?.filters === applied ? searched.current.search : null;
      const r = (await sessionsApi.list({ ...params, limit: PAGE_SIZE, offset: 0, ...(again ? { search: again, rerun: 1 } : {}) }, signal)).data;
      searched.current = { filters: applied, search: r.search };
      return { ...r, params };
    },
    placeholderData: keepPreviousData,
    // React Query doesn't start a refresh while one is still running. Further
    // pages stay as they are: a new search would move the rows being read.
    refetchInterval: autoRefresh && page === 0 ? 30_000 : false,
  });
  const ready = first.data && !first.isPlaceholderData ? first.data : null;
  const later = useQuery<SessionList>({
    queryKey: ['sessions-page', applied, page, first.dataUpdatedAt],
    enabled: page > 0 && ready !== null,
    queryFn: ({ signal }) => sessionsApi.list({
      ...ready!.params, limit: PAGE_SIZE, offset: page * PAGE_SIZE, search: ready!.search ?? undefined,
    }, signal).then((r) => r.data),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const data = page > 0 ? later.data ?? first.data : first.data;
  const isLoading = first.isLoading;
  const isFetching = first.isFetching || later.isFetching;
  const error = first.error ?? (page > 0 ? later.error : null);
  const refetch = first.refetch;

  const exporting = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => {
      const res = await sessionsApi.exportCsv({ ...ready!.params, search: ready!.search ?? undefined })
        .catch(async (e: unknown) => { throw new Error(await blobErrorMessage(e, 'The export failed')); });
      saveBlob(res.data, `sessions-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`);
    },
  });

  // A custom range without a start lists nothing, not the last range's rows.
  const waiting = applied.range === 'custom' && appliedCustom === null;
  const sessions = waiting ? [] : data?.sessions ?? [];
  const total = waiting ? 0 : data?.total ?? 0;
  const totalLabel = `${total.toLocaleString()}${!waiting && data?.totalCapped ? '+' : ''}`;
  // A failed search says so, rather than "No sessions found" (#684). A
  // request with no answer at all is the browser's own limit, or a proxy's.
  const errorText = error
    ? (error as { response?: { data?: { error?: string } } }).response?.data?.error
      ?? ((error as { code?: string }).code === 'ECONNABORTED' || /timeout/i.test((error as Error).message ?? '')
        ? 'The search took too long and was stopped. Try a shorter time range, or add an address, port or device.'
        : `The search failed: ${(error as Error).message || 'no answer from the server'}.`)
    : '';

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">
            Sessions
            {total > 0 && <span className="ml-2 text-sm font-normal text-gray-500 dark:text-slate-400">({totalLabel})</span>}
          </h1>
          <p className="text-sm text-gray-500 dark:text-slate-400">
            One row per connection from NetFlow, both directions together. Turned on per device on the{' '}
            <Link to="/network-services/netflow" className="text-blue-600 dark:text-blue-400 hover:underline">NetFlow</Link> page.
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap self-start sm:self-auto">
          <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-slate-300 cursor-pointer"
            title="Run the search again every 30 seconds while the first page shows. Turn it off to look back through history.">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => toggleAutoRefresh(e.target.checked)} />
            Auto-refresh
          </label>
          <button onClick={() => exporting.mutate()} disabled={exporting.isPending || waiting || !ready || total === 0}
            title={`Download ${data?.totalCapped ? 'the newest 10,000 sessions' : 'every session'} this search found, all pages of them`}
            className="btn-secondary flex items-center gap-2 whitespace-nowrap">
            <Download className={clsx('w-4 h-4', exporting.isPending && 'animate-pulse')} />{exporting.isPending ? 'Exporting…' : 'Export CSV'}
          </button>
          <button onClick={() => void refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-2">
            <RefreshCw className={clsx('w-4 h-4', isFetching && 'animate-spin')} />Refresh
          </button>
        </div>
      </div>

      {data?.paused && (
        <p role="alert" className="text-sm text-bad">
          MikroMan&apos;s disk is nearly full, so new sessions aren&apos;t being recorded. An admin can make room under
          Settings → Data Retention.
        </p>
      )}

      <form className="flex items-center gap-3 flex-wrap" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <div className="relative w-full sm:flex-1 sm:min-w-48">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input type="text" className="input pl-9" placeholder="Address or subnet (client, server, or NAT)"
            title="An address, or a subnet such as 192.168.10.0/24"
            value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Address" />
        </div>
        <input type="text" className="input w-full sm:w-48" placeholder="Talking to (address or subnet)"
          title="With an address: only the sessions between the two, whichever started them. Takes a subnet too, such as 10.0.0.0/8"
          value={peer} onChange={(e) => setPeer(e.target.value)} aria-label="Talking to" />
        <input type="text" inputMode="numeric" className="input w-full sm:w-28" placeholder="Port"
          value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} aria-label="Port" />
        <select className="input w-full sm:w-36" value={protocol} onChange={(e) => setProtocol(e.target.value)} aria-label="Protocol">
          <option value="">All protocols</option>
          <option value="tcp">TCP</option>
          <option value="udp">UDP</option>
          <option value="icmp">ICMP</option>
          <option value="icmpv6">ICMPv6</option>
          <option value="gre">GRE</option>
          <option value="esp">ESP</option>
        </select>
        <select className="input w-full sm:w-40" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="How it ended">
          <option value="">Any ending</option>
          {(Object.keys(REASONS) as SessionEndReason[]).map((r) => <option key={r} value={r}>{REASONS[r].label}</option>)}
        </select>
        <select className={clsx('input w-full', fromUrl.window ? 'sm:w-80' : 'sm:w-40')} value={range}
          onChange={(e) => setRange(e.target.value)} aria-label="Time range">
          {fromUrl.window && (
            <option value="window">
              {fromUrl.window.until
                ? `${formatDateTime(fromUrl.window.since, { year: undefined })} – ${formatDateTime(fromUrl.window.until, { year: undefined })}`
                : `Since ${formatDateTime(fromUrl.window.since, { year: undefined })}`}
            </option>
          )}
          {Object.entries(RANGES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          <option value="custom">Custom range…</option>
        </select>
        {range === 'custom' && (
          <>
            <input type="datetime-local" className="input w-full sm:w-52" value={customFrom} aria-label="From"
              title="Start of the range" onChange={(e) => setCustomFrom(e.target.value)} />
            <input type="datetime-local" className="input w-full sm:w-52" value={customTo} aria-label="To"
              title="End of the range; leave empty for now" min={customFrom || undefined}
              onChange={(e) => setCustomTo(e.target.value)} />
          </>
        )}
        <DevicePicker className="w-full sm:w-56" emptyLabel="All devices" devices={devices} aria-label="Device"
          value={deviceId ? Number(deviceId) : null}
          onChange={(id) => setDeviceId(id == null ? '' : String(id))} />
        <button type="submit" disabled={!!customError || (range === 'custom' && !custom)}
          className={clsx('flex items-center gap-2', dirty ? 'btn-primary' : 'btn-secondary')}>
          <Search className="w-4 h-4" />Search
        </button>
      </form>
      {(dirty || (isFetching && !isLoading)) && (
        <div className="text-sm text-gray-500 dark:text-slate-400">
          {isFetching && !isLoading ? 'Searching…' : 'Filters changed: press Search or Enter to run it.'}
        </div>
      )}

      {range === 'custom' && !customFrom && (
        <div className="text-sm text-gray-500 dark:text-slate-400">Pick a start time to list sessions.</div>
      )}
      {customError && <div className="text-sm text-red-600 dark:text-red-400">{customError}</div>}
      {exporting.error && <div role="alert" className="text-sm text-red-600 dark:text-red-400">{exporting.error.message}</div>}
      {exporting.isSuccess && data?.totalCapped && (
        <div className="text-sm text-gray-500 dark:text-slate-400">The file has the newest 10,000 sessions. To get older ones, narrow the search or end its time range earlier.</div>
      )}
      {errorText && <div className="text-sm text-red-600 dark:text-red-400">{errorText}</div>}

      {isLoading ? (
        <div className="flex items-center justify-center h-48 text-gray-400">Loading...</div>
      ) : sessions.length === 0 && errorText ? null : sessions.length === 0 ? (
        <div className="card p-12 flex flex-col items-center gap-3 text-center">
          <ArrowRightLeft className="w-12 h-12 text-gray-300 dark:text-slate-600" />
          <p className="text-gray-500 dark:text-slate-400">No sessions found</p>
          <p className="text-xs text-gray-400 dark:text-slate-500 max-w-md">
            Sessions are recorded for devices that export NetFlow with the session log turned on, under{' '}
            <Link to="/network-services/netflow" className="text-blue-600 dark:text-blue-400 hover:underline">Network Services → NetFlow</Link>.
          </p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-slate-700">
                  <th className="table-header px-4 py-2.5 text-left">Ended</th>
                  <th className="table-header px-4 py-2.5 text-left">Device</th>
                  <th className="table-header px-4 py-2.5 text-left">Client</th>
                  <th className="table-header px-4 py-2.5 text-left">Server</th>
                  <th className="table-header px-4 py-2.5 text-left">Proto</th>
                  <th className="table-header px-4 py-2.5 text-left">App</th>
                  <th className="table-header px-4 py-2.5 text-right">Duration</th>
                  <th className="table-header px-4 py-2.5 text-right" title="Client to server">Sent</th>
                  <th className="table-header px-4 py-2.5 text-right" title="Server to client">Received</th>
                  <th className="table-header px-4 py-2.5 text-left">Ended how</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {sessions.map((s) => <SessionRow key={s.id} s={s} formatDateTime={formatDateTime}
                  onAddress={(a) => { setAddress(a); setApplied({ ...applied, address: a }); setPage(0); exporting.reset(); }} />)}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-gray-500 dark:text-slate-400">
            Showing {(page * PAGE_SIZE + 1).toLocaleString()}–{(page * PAGE_SIZE + sessions.length).toLocaleString()} of {totalLabel}
          </span>
          <div className="flex gap-2">
            <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className="btn-secondary py-1 text-xs">← Previous</button>
            <button onClick={() => setPage((p) => p + 1)} disabled={(page + 1) * PAGE_SIZE >= total && !data?.totalCapped}
              className="btn-secondary py-1 text-xs">Next →</button>
          </div>
        </div>
      )}
    </div>
  );
}

function SessionRow({ s, formatDateTime, onAddress }: {
  s: NetflowSession;
  formatDateTime: ReturnType<typeof useDateTimeFormat>['formatDateTime'];
  onAddress: (a: string) => void;
}) {
  const reason = REASONS[s.end_reason] ?? REASONS['aged-out'];
  const tcp = s.protocol === 6;
  const addr = (a: string, p: number | null) => (
    <button onClick={() => onAddress(a)} title="Show this address's sessions" className="hover:text-blue-600 dark:hover:text-blue-400">
      {hostPort(a, p, s.protocol)}
    </button>
  );
  return (
    <tr>
      <td className="px-4 py-2.5 text-xs font-mono text-gray-500 dark:text-slate-400 whitespace-nowrap"
        title={`Started ${formatDateTime(s.started_at)}`}>{formatDateTime(s.ended_at)}</td>
      <td className="px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400 whitespace-nowrap">
        {s.device_name ?? (s.exporter ? <span title="Router not identified">{s.exporter}</span> : '—')}
      </td>
      <td className="px-4 py-2.5 text-xs font-mono text-gray-700 dark:text-slate-300 whitespace-nowrap">
        {addr(s.client_addr, s.client_port)}
        {s.client_name && s.client_mac && (
          <Link to={`/clients/${encodeURIComponent(s.client_mac)}`} className="block font-sans text-[11px] text-blue-600 dark:text-blue-400 hover:underline">{s.client_name}</Link>
        )}
        {s.client_nat_addr && (
          <div className="text-[11px] text-gray-400 dark:text-slate-500" title="The client's address after NAT, as the server saw it">
            NAT {hostPort(s.client_nat_addr, s.client_nat_port, s.protocol)}
          </div>
        )}
      </td>
      <td className="px-4 py-2.5 text-xs font-mono text-gray-700 dark:text-slate-300 whitespace-nowrap">
        {addr(s.server_addr, s.server_port)}
        {s.server_client_name && s.server_client_mac ? (
          <Link to={`/clients/${encodeURIComponent(s.server_client_mac)}`} className="block font-sans text-[11px] text-blue-600 dark:text-blue-400 hover:underline">{s.server_client_name}</Link>
        ) : s.server_name && (
          <div className="font-sans text-[11px] text-gray-500 dark:text-slate-400 truncate max-w-[16rem]" title="The name a DNS lookup answered with (#366)">{s.server_name}</div>
        )}
        {s.server_nat_addr && (
          <div className="text-[11px] text-gray-400 dark:text-slate-500" title="The address the client connected to, before a port forward">
            via {hostPort(s.server_nat_addr, s.server_nat_port, s.protocol)}
          </div>
        )}
      </td>
      <td className="px-4 py-2.5 text-xs font-mono text-gray-500 dark:text-slate-400 whitespace-nowrap">{PROTOCOL_NAMES[s.protocol] ?? s.protocol}</td>
      <td className="px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400 whitespace-nowrap">{s.app ?? '—'}</td>
      <td className="px-4 py-2.5 text-xs text-right text-gray-500 dark:text-slate-400 whitespace-nowrap">
        {duration(new Date(s.ended_at).getTime() - new Date(s.started_at).getTime())}
      </td>
      <td className="px-4 py-2.5 text-xs text-right text-gray-700 dark:text-slate-300 whitespace-nowrap" title={`${s.packets_out.toLocaleString()} packets`}>
        {formatBytes(s.bytes_out)}
      </td>
      <td className="px-4 py-2.5 text-xs text-right text-gray-700 dark:text-slate-300 whitespace-nowrap" title={`${s.packets_in.toLocaleString()} packets`}>
        {formatBytes(s.bytes_in)}
      </td>
      <td className="px-4 py-2.5 whitespace-nowrap">
        <span className={clsx('px-1.5 py-0.5 rounded text-[11px] font-medium', reason.cls)}
          title={tcp ? `${reason.title}. Flags: client ${tcpFlags(s.flags_out)}, server ${tcpFlags(s.flags_in) || 'none'}` : reason.title}>
          {reason.label}
        </span>
      </td>
    </tr>
  );
}
