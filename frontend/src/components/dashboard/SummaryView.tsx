import { useMemo, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { format } from 'date-fns';
import { clientsApi, eventsApi, metricsApi, settingsApi, trafficApi } from '../../services/api';
import type { Device, MetricsSummary } from '../../types';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useRowsHeight } from '../../hooks/useRowsHeight';
import { barLabel, barMinutes, clientTrend, countTicks, rangeMinutes, timeTicks } from '../../utils/clientBars';
import { byAttention, CARD_ROWS } from '../../utils/deviceCards';
import { chartTooltip } from '../common/chartTooltip';
import DeviceTypePill from '../devices/DeviceTypePill';
import ProxyUsageCard from '../ProxyUsageCard';
import DeviceLocationsMap from './DeviceLocationsMap';
import { Empty, Panel, TOUCH } from './Panel';
import SegmentedControl from './SegmentedControl';
import StatusBar from './StatusBar';
import StatusDot from './StatusDot';

const formatBytes = (bytes: number) => {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${bytes} B`;
};

// ─── Clients ──────────────────────────────────────────────────────────────────

const RANGES = (['1h', '6h', '24h', '7d'] as const).map((r) => ({ value: r as string, label: r as string }));

const toPoints = (series: { time: string; value: number }[]) => series.map((p) => ({ ts: new Date(p.time).getTime(), value: p.value }));

function LineKey({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="h-0.5 w-3.5 rounded-full" style={{ background: color }} aria-hidden="true" />{children}
    </span>
  );
}

function ClientsPanel({ className }: { className?: string }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [range, setRange] = useState(() => localStorage.getItem('dashboard:chart-range') ?? '24h');
  const { data: series = [] } = useQuery({
    queryKey: ['clients-over-time', range],
    queryFn: () => metricsApi.clientsOverTime(range).then((r) => r.data),
    // Same pace as the number above it, so the end of the line keeps up with it.
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
  // The day before comes out of the week's series. It no longer changes, so it's read rarely.
  const { data: week = [] } = useQuery({
    queryKey: ['clients-over-time', '7d'],
    queryFn: () => metricsApi.clientsOverTime('7d').then((r) => r.data),
    staleTime: 30 * 60_000,
    enabled: range !== '7d',
  });
  // Long ranges are grouped into wider slots of time, each point the slot's
  // peak, so no sample is dropped.
  const slot = barMinutes(rangeMinutes(range));
  const trend = useMemo(() => clientTrend(toPoints(series), range === '7d' ? [] : toPoints(week), slot), [series, week, range, slot]);
  const counted = trend.filter((p): p is typeof p & { value: number } => p.value !== null);
  const peak = counted.reduce((top, p) => (p.value > top.value ? p : top), counted[0]);
  const last = counted[counted.length - 1];
  const hasBefore = trend.some((p) => p.before !== null);
  const [from, to] = [trend[0]?.ts ?? 0, trend[trend.length - 1]?.ts ?? 0];
  const counts = countTicks(Math.max(0, ...trend.map((p) => Math.max(p.value ?? 0, p.before ?? 0))));
  // Near an edge the peak's label leans inwards.
  const peakAt = peak && to > from ? (peak.ts - from) / (to - from) : 0.5;
  const dot = { r: 4, fill: 'var(--accent)', stroke: 'var(--surface)', strokeWidth: 2 };

  return (
    <Panel title="Connected Clients" to="/clients" className={className} aside={
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-2">
        <span title={`Each point is the most clients at once in its ${barLabel(slot)} slot.`}><LineKey color="var(--accent)">Clients</LineKey></span>
        {hasBefore && <LineKey color="var(--ink-4)">24h earlier</LineKey>}
        <SegmentedControl label="Time range" options={RANGES} value={range}
          onChange={(r) => { setRange(r); localStorage.setItem('dashboard:chart-range', r); }} />
      </div>
    }>
      {last ? (
        <div className="min-h-[230px] flex-1" role="group"
          aria-label={`Connected clients, last ${range}. Peak ${peak.value} at ${formatDateTime(new Date(peak.ts))}, latest ${last.value}.`}>
          <ResponsiveContainer width="100%" height="100%" minHeight={230}>
            <ComposedChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="clients-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.2} />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="var(--line-soft)" vertical={false} />
              <XAxis dataKey="ts" type="number" scale="time" domain={[from, to]} ticks={timeTicks(from, to, range)}
                interval="equidistantPreserveStart" minTickGap={12}
                axisLine={{ stroke: 'var(--line)' }} tickLine={false} tick={{ fontSize: 11, fill: 'var(--ink-3)' }}
                tickFormatter={(t) => range === '7d' ? format(new Date(t as number), 'MMM d') : formatTime(new Date(t as number))} />
              <YAxis width={34} domain={[0, counts[counts.length - 1] || 1]} ticks={counts} axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: 'var(--ink-3)' }} />
              <Tooltip
                cursor={{ stroke: 'var(--ink-3)', strokeWidth: 1 }}
                formatter={(v, name, item) => {
                  const low = (item?.payload as { low?: number | null } | undefined)?.low;
                  return [name === 'Clients' && low != null && low !== Number(v) ? `${Number(v)} (low ${low})` : Number(v), name];
                }}
                labelFormatter={(t) => `${formatDateTime(new Date(t as number), { year: undefined })} to ${formatTime(new Date((t as number) + slot * 60_000))}`}
                {...chartTooltip}
                itemStyle={{ color: 'var(--ink)' }}
              />
              {hasBefore && <Line type="monotone" dataKey="before" name="24h earlier" stroke="var(--ink-4)" strokeWidth={1.5} dot={false}
                activeDot={{ ...dot, r: 3, fill: 'var(--ink-4)' }} connectNulls isAnimationActive={false} />}
              <Area type="monotone" dataKey="value" name="Clients" stroke="var(--accent)" strokeWidth={2} strokeLinecap="round" fill="url(#clients-fill)"
                dot={false} activeDot={dot} isAnimationActive={false} />
              <ReferenceDot x={last.ts} y={last.value} {...dot} />
              <ReferenceDot x={peak.ts} y={peak.value} {...dot} label={{
                value: `Peak ${peak.value}`, fontSize: 12, fontWeight: 600, fill: 'var(--ink)',
                position: 'top', textAnchor: peakAt < 0.08 ? 'start' : peakAt > 0.92 ? 'end' : 'middle',
              }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      ) : <Empty>No data yet</Empty>}
    </Panel>
  );
}

// ─── Devices ──────────────────────────────────────────────────────────────────

const TYPES = [
  { type: 'switch', label: 'Switches' },
  { type: 'wireless_ap', label: 'Wireless APs' },
  { type: 'wisp', label: 'Wireless Systems' },
  { type: 'router', label: 'Routers' },
];

/** Once a type has more devices than this, about four rows, every type gets a bar instead. */
const MAX_SQUARES = 40;

/** Offline, and not a device that's expected to be at times. */
const isDown = (d: Device) => d.status === 'offline' && !d.intermittent;
const statusColor = (d: Device) => d.status === 'online' ? 'var(--good)' : isDown(d) ? 'var(--bad)' : 'var(--ink-4)';

/** Every device as a square in its status color, by type; bars for a large fleet. The list below names them. */
function DeviceMix({ devices }: { devices: Device[] }) {
  const known = new Set(TYPES.map((t) => t.type));
  const groups = [
    ...TYPES.map((t) => ({ ...t, devices: devices.filter((d) => d.device_type === t.type) })),
    { type: 'other', label: 'Other', devices: devices.filter((d) => !known.has(d.device_type)) },
  ].filter((g) => g.type !== 'other' || g.devices.length > 0);
  const squares = groups.every((g) => g.devices.length <= MAX_SQUARES);
  return (
    <ul className="mb-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-[repeat(auto-fit,minmax(110px,1fr))]">
      {groups.map((g) => {
        const down = g.devices.filter(isDown).length;
        const online = g.devices.filter((d) => d.status === 'online').length;
        return (
          <li key={g.type} className="min-w-0">
            <p className="text-xs text-ink-2">{g.label}</p>
            <p className="mb-2 mt-0.5 flex items-baseline gap-2">
              <span className="text-lg font-semibold leading-6 text-ink">{g.devices.length}</span>
              {down > 0 && <span className="text-xs font-medium text-bad">{down} offline</span>}
            </p>
            {squares ? (
              <div className="flex flex-wrap gap-[3px]" aria-hidden="true">
                {byAttention(g.devices).map((d) => <span key={d.id} title={`${d.name}: ${d.status}`} className="size-2.5 rounded-[3px]" style={{ background: statusColor(d) }} />)}
              </div>
            ) : (
              <div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                {[[down, 'var(--bad)'], [online, 'var(--good)'], [g.devices.length - down - online, 'var(--ink-4)']].map(([count, color]) => (
                  Number(count) > 0 && <span key={color} className="min-w-0.5" style={{ flexGrow: count, background: String(color) }} />
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function DevicesPanel({ devices, className }: { devices: Device[]; className?: string }) {
  const [listRef, listPx] = useRowsHeight(5, 44);
  return (
    <Panel title="Devices" to="/devices" className={className}>
      {devices.length === 0 ? <Empty>No devices yet</Empty> : (
        <>
          <DeviceMix devices={devices} />
          {/* A large fleet gets the devices needing attention, not a page of names (#303). */}
          <ul ref={listRef} className="-mx-2 overflow-y-auto" style={{ maxHeight: listPx }}>
            {byAttention(devices).slice(0, CARD_ROWS).map((d) => (
              <li key={d.id}>
                <Link to={`/devices/${d.id}`} className="flex min-h-11 flex-wrap items-center gap-x-3 rounded-md px-2 py-1 hover:bg-surface-2 focus-visible:-outline-offset-2">
                  <StatusDot color={statusColor(d)} size={7} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink">{d.name}</span>
                    <span className="block truncate text-xs text-ink-3">
                      {d.status !== 'online' && <span className="font-medium capitalize" style={{ color: isDown(d) ? 'var(--bad)' : undefined }}>{d.status} · </span>}
                      {d.model}
                    </span>
                  </span>
                  <span className="mono text-right text-xs text-ink-3 max-sm:order-last max-sm:w-full max-sm:pl-[19px] max-sm:text-left">
                    {d.ros_version}
                    {d.firmware_update_available && <span className="text-warn" title="RouterOS update available"><ArrowRight className="mx-1 inline size-3" aria-label="to" />{d.latest_ros_version ?? 'update'}</span>}
                    {d.routerboard_upgrade_available && <span className="block text-warn" title="RouterBOOT update available">RouterBOOT<ArrowRight className="mx-1 inline size-3" aria-label="to" />{d.upgrade_firmware_version ?? 'update'}</span>}
                  </span>
                  <DeviceTypePill type={d.device_type} />
                </Link>
              </li>
            ))}
          </ul>
          {devices.length > CARD_ROWS && (
            <Link to="/devices" className="mt-2 text-xs text-accent hover:underline" title="Offline devices and updates come first.">
              First {CARD_ROWS} of {devices.length}. View all
            </Link>
          )}
        </>
      )}
    </Panel>
  );
}

// ─── Top talkers ──────────────────────────────────────────────────────────────

interface Talker { mac: string; name: string; bytes: number; down?: number; up?: number }

/** Upload is the accent, lighter: the same measure in the other direction. */
const UP_OPACITY = 0.45;

function TalkersPanel({ className }: { className?: string }) {
  // Prefer NetFlow, the Traffic page's source, so the numbers match everywhere;
  // without it, the devices' own per-connection counters.
  const { data: netflow = [], isLoading } = useQuery({
    queryKey: ['traffic-top-clients', '24h', 8],
    queryFn: () => trafficApi.topClients('24h', 8).then((r) => r.data),
    refetchInterval: 60_000,
  });
  const usingNetflow = netflow.length > 0;
  const { data: counters = [], isError } = useQuery({
    queryKey: ['top-clients'],
    queryFn: () => metricsApi.topClients(8).then((r) => r.data),
    refetchInterval: 60_000,
    enabled: !isLoading && !usingNetflow,
  });
  const talkers: Talker[] = (usingNetflow
    ? netflow.map((c) => ({
        mac: c.mac, bytes: c.total_bytes, down: c.download_bytes, up: c.upload_bytes,
        name: c.mac === 'unknown' ? 'Unattributed (local)' : c.mac === 'other' ? 'Other clients' : c.custom_name || c.hostname || c.vendor || c.mac,
      }))
    : counters.map((c) => ({ mac: c.mac_address, bytes: c.total_bytes, name: c.custom_name || c.hostname || c.vendor || c.mac_address }))
  ).slice(0, 5);
  const most = talkers[0]?.bytes || 1;

  return (
    <Panel title="Top Talkers" to="/traffic" className={className} aside={
      <span className="flex flex-wrap items-center gap-x-3 text-xs text-ink-3" title={usingNetflow ? 'Measured by NetFlow.' : 'Counted by your devices. Turn on NetFlow to see the last 24 hours.'}>
        {usingNetflow && [['Down', 1], ['Up', UP_OPACITY]].map(([label, opacity]) => (
          <span key={label} className="inline-flex items-center gap-1.5 text-ink-2">
            <span className="size-2 rounded-sm" style={{ background: 'var(--accent)', opacity }} aria-hidden="true" />{label}
          </span>
        ))}
        {usingNetflow ? 'last 24h' : 'since connecting'}
      </span>
    }>
      {talkers.length > 0 ? (
        <ol className="-mx-2">
          {talkers.map((t) => {
            const split = t.down != null && t.up != null ? `${formatBytes(t.down)} down, ${formatBytes(t.up)} up` : undefined;
            const row = (
              <>
                <span className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 truncate text-ink">{t.name}</span>
                  <span className="shrink-0 text-xs text-ink-2 num-tab">{formatBytes(t.bytes)}{split && <span className="sr-only">, {split}</span>}</span>
                </span>
                <span className="mt-1.5 flex h-2 gap-0.5" aria-hidden="true">
                  {(t.down != null && t.up != null ? [[t.down, 1], [t.up, UP_OPACITY]] : [[t.bytes, 1]]).filter(([bytes]) => bytes > 0).map(([bytes, opacity], i) => (
                    <span key={i} className="min-w-0.5 last:rounded-r" style={{ width: `${(bytes / most) * 100}%`, background: 'var(--accent)', opacity }} />
                  ))}
                </span>
                {/* No hover on a touchscreen, so the amounts are written out. */}
                {split && <span className="mt-1 hidden text-xs text-ink-3 [@media(pointer:coarse)]:block" aria-hidden="true">{split}</span>}
              </>
            );
            return (
              <li key={t.mac}>
                {t.mac === 'unknown' || t.mac === 'other'
                  ? <span className="block px-2 py-2">{row}</span>
                  : <Link to={`/clients/${encodeURIComponent(t.mac)}`} title={[t.mac, split].filter(Boolean).join(' · ')} className="block rounded-md px-2 py-2 hover:bg-surface-2">{row}</Link>}
              </li>
            );
          })}
        </ol>
      ) : <Empty>{!usingNetflow && isError ? <span className="text-warn">Couldn’t load clients</span> : 'No active clients'}</Empty>}
    </Panel>
  );
}

// ─── Activity ─────────────────────────────────────────────────────────────────

const SEVERITIES = [
  { value: 'error', label: 'Errors', color: 'var(--bad)' },
  { value: 'warning', label: 'Warnings', color: 'var(--warn)' },
  { value: 'info', label: 'Info', color: 'var(--info)' },
];
const SEVERITY_KEY = 'dashboard:severities';

function loadSeverities(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SEVERITY_KEY) ?? 'null');
    if (Array.isArray(saved)) return SEVERITIES.map((s) => s.value).filter((s) => saved.includes(s));
  } catch { /* ignore */ }
  return SEVERITIES.map((s) => s.value);
}

function ActivityPanel({ className }: { className?: string }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [shown, setShown] = useState(loadSeverities);
  const toggle = (s: string) => setShown((prev) => {
    const next = prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s];
    localStorage.setItem(SEVERITY_KEY, JSON.stringify(next));
    return next;
  });
  const severity = shown.length === 0 || shown.length === SEVERITIES.length ? undefined : shown.join(',');
  const { data } = useQuery({
    queryKey: ['events-recent', severity],
    queryFn: () => eventsApi.recent({ limit: 5, severity }).then((r) => r.data),
    refetchInterval: 30_000,
  });
  const events = data?.events ?? [];

  return (
    <Panel title="Activity" to={severity ? `/events?severity=${severity}` : '/events'} className={className} aside={
      <div role="group" aria-label="Show" className="flex gap-1">
        {SEVERITIES.map((s) => {
          const on = shown.includes(s.value);
          return (
            <button key={s.value} type="button" aria-pressed={on} onClick={() => toggle(s.value)}
              className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-surface-3 ${TOUCH} ${on ? 'text-ink' : 'text-ink-3 line-through'}`}>
              <span className="size-2 rounded-full border" style={{ borderColor: s.color, background: on ? s.color : 'transparent' }} aria-hidden="true" />
              {s.label}
            </button>
          );
        })}
      </div>
    }>
      {events.length > 0 ? (
        <ul className="divide-y divide-line-soft">
          {events.map((ev) => {
            const kind = ev.severity === 'critical' ? SEVERITIES[0] : SEVERITIES.find((s) => s.value === ev.severity);
            const at = new Date(ev.event_time);
            return (
              <li key={ev.id} className="flex gap-3 py-2 first:pt-0 last:pb-0">
                <span className="mt-1.5"><StatusDot color={kind?.color ?? 'var(--ink-3)'} size={7} /></span>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[13px] text-ink [overflow-wrap:anywhere]" title={ev.message}><span className="sr-only">{ev.severity}: </span>{ev.message}</p>
                  <p className="truncate text-xs text-ink-3">{ev.device_name}</p>
                </div>
                <time dateTime={at.toISOString()} title={formatDateTime(at)} className="shrink-0 text-xs leading-5 text-ink-3 num-tab">
                  {formatTime(at, { second: '2-digit' })}
                </time>
              </li>
            );
          })}
        </ul>
      ) : <Empty>No recent events</Empty>}
    </Panel>
  );
}

// ─── View ─────────────────────────────────────────────────────────────────────

export default function SummaryView({ summary, devices }: { summary?: MetricsSummary; devices: Device[] }) {
  // Off until settings have loaded (outside review U6): unknown used to count as on,
  // so a local-only install fetched map tiles and geocoding before, or without, the setting (#106, #159).
  const { data: settings } = useQuery({
    queryKey: ['app-settings'],
    queryFn: () => settingsApi.get().then((r) => r.data),
    staleTime: 300_000,
  });
  const mapsEnabled = settings !== undefined && settings['maps_enabled'] !== false;
  const { data: wireless } = useQuery({
    queryKey: ['wireless-clients-active'],
    // limit 0: the total alone, without a page of rows or the VLAN list.
    queryFn: () => clientsApi.list({ active: true, client_type: 'wireless', limit: 0 }).then((r) => r.data),
    refetchInterval: 30_000,
  });
  const mapped = useMemo(() => devices.filter((d) => d.effective_location?.lat != null).length, [devices]);
  const mapAside = <span className="text-xs text-ink-3 num-tab">{mapped} of {devices.length} mapped</span>;

  return (
    <div className="space-y-4">
      <StatusBar summary={summary} wireless={wireless?.total} />
      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <ClientsPanel />
        <ActivityPanel />
        <DevicesPanel devices={devices} />
        <TalkersPanel />
      </div>
      {/* Renders nothing unless a container proxy has logged connections. */}
      <ProxyUsageCard />
      {mapsEnabled && (
        <Panel title="Locations" to="/sites" aside={mapAside}>
          <DeviceLocationsMap devices={devices} />
        </Panel>
      )}
    </div>
  );
}
