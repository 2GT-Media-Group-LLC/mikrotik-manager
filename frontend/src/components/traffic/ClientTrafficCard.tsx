import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { parseISO, format } from 'date-fns';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ExternalLink, User, X } from 'lucide-react';
import clsx from 'clsx';
import { trafficApi, type TrafficTopClient } from '../../services/api';
import { formatBytes } from '../../utils/formatBytes';
import { trafficFormat } from '../../utils/trafficUnits';
import { useThemeStore } from '../../store/themeStore';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { chartTooltip } from '../common/chartTooltip';
import { appIcon } from './ApplicationsCard';
import DestinationsList from './DestinationsList';
import DnsNamesList from './DnsNamesList';
import { isRealClient, trafficClientLabel } from '../../utils/trafficClients';

type Tab = 'protocols' | 'applications' | 'destinations' | 'names';
const TAB_LABEL: Record<Tab, string> = {
  protocols: 'Protocols', applications: 'Applications', destinations: 'Where it goes', names: 'Names looked up',
};

export function talkerLabel(c: Pick<TrafficTopClient, 'mac' | 'custom_name' | 'hostname' | 'vendor'>): string {
  return trafficClientLabel(c);
}

const compact = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1e3).toFixed(1)}K` : `${(n / 1e6).toFixed(1)}M`);

/**
 * One top talker opened on the Traffic page (#524): what it did over the
 * page's window, by protocol, application, destination and DNS name, without
 * leaving the page. The client's own page is a link away.
 */
export default function ClientTrafficCard({ client, range, days, onClose }: {
  client: TrafficTopClient;
  /** The page's window: a preset or a zoomed from/to. */
  range: string;
  /** The window spans days: date labels on the chart. */
  days: boolean;
  onClose: () => void;
}) {
  const { mac } = client;
  const real = isRealClient(mac);
  // 'other' is many clients counted together: no destinations or names are kept for it.
  // Multicast streams look nothing up: their destinations are the groups (#664).
  const tabs: Tab[] = mac === 'other' ? ['protocols', 'applications']
    : mac === 'multicast' ? ['protocols', 'applications', 'destinations'] : ['protocols', 'applications', 'destinations', 'names'];
  const [tab, setTab] = useState<Tab>('protocols');
  const [openProto, setOpenProto] = useState<string | null>(null);
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const tf = trafficFormat(useThemeStore((s) => s.trafficUnits), compact);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['traffic-client', mac, range],
    queryFn: () => trafficApi.client(mac, range).then((r) => r.data),
  });
  const apps = useQuery({
    queryKey: ['traffic-applications', range, mac],
    queryFn: () => trafficApi.applications(range, mac).then((r) => r.data),
    enabled: tab === 'applications',
  });

  const series = (data?.series ?? []).map((p) => ({
    time: p.time, download: tf.bytes(p.download, p.seconds), upload: tf.bytes(p.upload, p.seconds),
  }));
  const protocols = data?.apps ?? [];
  const protoTotal = protocols.reduce((s, a) => s + a.bytes, 0);
  const protoMax = Math.max(1, ...protocols.map((a) => a.bytes));
  const applications = apps.data?.applications ?? [];
  const appMax = Math.max(1, ...applications.map((a) => a.total_bytes));
  const tick = (t: string) => { try { return days ? format(parseISO(t), 'MMM d') : formatTime(parseISO(t)); } catch { return t; } };
  // Over days, one tick per day (the first point of each), so a date isn't shown twice.
  const dayTicks = days ? (() => {
    const firsts = series.filter((p, i) => i === 0 || tick(p.time) !== tick(series[i - 1].time)).map((p) => p.time);
    const step = Math.ceil(firsts.length / 7);
    return firsts.filter((_, i) => i % step === 0);
  })() : undefined;

  return (
    <div className="card overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-200 dark:border-slate-700 flex items-center gap-2">
        <User className="w-4 h-4 text-blue-500 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="truncate">
            <h2 className="inline text-sm font-semibold text-gray-700 dark:text-slate-200">{talkerLabel(client)}</h2>
            {real && <span className="ml-2 font-mono text-xs text-gray-400 dark:text-slate-500">{client.ip_address || mac}</span>}
          </div>
          <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-slate-400" title="This client's traffic in the range">
            <span className="inline-flex items-center gap-0.5"><ArrowDown className="w-3 h-3" />{formatBytes(client.download_bytes)}</span>
            <span className="inline-flex items-center gap-0.5"><ArrowUp className="w-3 h-3" />{formatBytes(client.upload_bytes)}</span>
          </div>
        </div>
        {real && (
          <Link to={`/clients/${encodeURIComponent(mac)}`} title="Open this client's page"
            className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline flex-shrink-0">
            Open client<ExternalLink className="w-3 h-3" />
          </Link>
        )}
        <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-slate-200" title="Close"><X className="w-4 h-4" /></button>
      </div>

      {isLoading ? <div className="h-28 m-5 bg-gray-100 dark:bg-slate-700/40 rounded animate-pulse" />
        : isError ? <div className="p-6 text-center text-sm text-red-500">The metrics database could not be read, so this data is unavailable right now.</div>
        : series.length > 0 && (
          <div className="px-3 pt-3">
            <ResponsiveContainer width="100%" height={110}>
              <AreaChart data={series} margin={{ top: 10, right: 8, bottom: 0, left: 0 }}>
                <XAxis dataKey="time" tickFormatter={tick} ticks={dayTicks} tick={{ fontSize: 10 }} stroke="currentColor"
                  interval="preserveStartEnd" minTickGap={days ? 6 : 40} />
                <YAxis tickFormatter={(v) => tf.bytesLabel(v)} tick={{ fontSize: 10 }} width={tf.rate ? 76 : 62} stroke="currentColor" />
                <Tooltip
                  labelFormatter={(t) => { try { return formatDateTime(parseISO(String(t)), { year: undefined }); } catch { return String(t); } }}
                  formatter={(value, name) => [tf.bytesLabel(Number(value)), name === 'download' ? 'Download' : 'Upload']}
                  {...chartTooltip}
                />
                <Area type="monotone" dataKey="download" stroke="#3b82f6" fill="#3b82f620" strokeWidth={1.5} dot={false} />
                <Area type="monotone" dataKey="upload" stroke="#8b5cf6" fill="#8b5cf620" strokeWidth={1.5} dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}

      <div className="px-5 pt-3 pb-2 flex gap-1 flex-wrap text-xs" role="tablist">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={clsx('px-2.5 py-1 rounded', tab === t ? 'bg-blue-600 text-white' : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700/40')}>
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      {tab === 'protocols' && (
        isLoading ? <div className="p-6 text-center text-sm text-gray-400">Loading…</div>
          : protocols.length === 0 ? <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">No traffic in this range.</div>
          : (
            <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-[28rem] overflow-y-auto border-t border-gray-100 dark:border-slate-800">
              {protocols.map((a) => {
                const isOpen = openProto === a.app;
                const canOpen = mac !== 'other';
                return (
                  <div key={a.app}>
                    <button type="button" disabled={!canOpen} aria-expanded={canOpen ? isOpen : undefined}
                      onClick={() => setOpenProto(isOpen ? null : a.app)}
                      title={canOpen ? `Where this client's ${a.app} traffic goes` : undefined}
                      className={clsx('w-full text-left px-5 py-2', canOpen && 'hover:bg-blue-50 dark:hover:bg-slate-700/40')}>
                      <div className="flex items-center gap-2 mb-1">
                        {canOpen && (isOpen ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" /> : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />)}
                        <span className="text-sm text-gray-900 dark:text-white flex-1 truncate">{a.app}</span>
                        <span className="text-xs text-gray-500 dark:text-slate-400 w-12 text-right">{protoTotal > 0 ? `${((a.bytes / protoTotal) * 100).toFixed(1)}%` : ''}</span>
                        <span className="text-sm font-semibold text-gray-700 dark:text-slate-200 w-20 text-right">{formatBytes(a.bytes)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
                        <div className="h-full rounded-full bg-indigo-500" style={{ width: `${Math.max(2, (a.bytes / protoMax) * 100)}%` }} />
                      </div>
                    </button>
                    {isOpen && (
                      <div className="border-t border-gray-100 dark:border-slate-800 bg-gray-50/60 dark:bg-slate-900/40">
                        <DestinationsList range={range} app={a.app} mac={mac} limit={10} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
      )}

      {tab === 'applications' && (
        apps.isLoading ? <div className="p-6 text-center text-sm text-gray-400">Loading…</div>
          : apps.isError ? <div className="p-6 text-center text-sm text-red-500">Applications couldn&apos;t be read right now.</div>
          : applications.length === 0 ? <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">No destinations recorded in this range.</div>
          : (
            <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-[28rem] overflow-y-auto border-t border-gray-100 dark:border-slate-800">
              {applications.map((a) => {
                const Icon = appIcon(a.category, a.kind);
                return (
                  <div key={a.id} className="px-5 py-2">
                    <div className="flex items-center gap-2 mb-1">
                      <Icon className={clsx('w-4 h-4 flex-shrink-0', a.kind === 'service' ? 'text-indigo-500' : 'text-gray-400')} />
                      <span className={clsx('text-sm truncate flex-1', a.kind === 'service' ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-600 dark:text-slate-300')}>{a.name}</span>
                      {a.kind === 'owner' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400 flex-shrink-0"
                          title="No application matched; this is who owns the addresses">owner</span>
                      )}
                      <span className="text-xs text-gray-500 dark:text-slate-400 w-12 text-right flex-shrink-0">{(a.share * 100).toFixed(1)}%</span>
                      <span className="text-sm font-semibold text-gray-700 dark:text-slate-200 w-20 text-right flex-shrink-0">{formatBytes(a.total_bytes)}</span>
                    </div>
                    <div className="ml-6 h-1.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
                      <div className={clsx('h-full rounded-full', a.kind === 'service' ? 'bg-indigo-500' : 'bg-gray-400')}
                        style={{ width: `${Math.max(2, (a.total_bytes / appMax) * 100)}%` }} />
                    </div>
                  </div>
                );
              })}
              {(apps.data?.other_bytes ?? 0) > 0 && (
                <div className="px-5 py-2 text-xs text-gray-400 dark:text-slate-500">
                  Plus {formatBytes(apps.data!.other_bytes)} to addresses not kept one by one.
                </div>
              )}
            </div>
          )
      )}

      {tab === 'destinations' && (
        <div className="border-t border-gray-100 dark:border-slate-800">
          <DestinationsList range={range} mac={mac} limit={25} className="max-h-[28rem] overflow-y-auto" />
        </div>
      )}
      {tab === 'names' && (
        <div className="border-t border-gray-100 dark:border-slate-800">
          <DnsNamesList range={range} mac={mac} limit={30} className="max-h-[28rem] overflow-y-auto" />
        </div>
      )}
    </div>
  );
}
