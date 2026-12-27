import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { useState, useEffect, useRef, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import {
  AlertTriangle, Wifi, MapPin, ArrowUpCircle, Cpu, X,
  RefreshCw, Terminal, HardDrive, GitBranch, Activity,
  Shield, Clock, FileText, Bell, ChevronRight, } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { metricsApi, eventsApi, devicesApi, clientsApi, trafficApi, operationsApi, topologyApi, systemApi, settingsApi, sitesApi } from '../services/api';
import type { OpsAttentionItem, OpsCapacityRow, OpsActivityItem } from '../services/api';
import TerminalModal from '../components/TerminalModal';
import ProxyUsageCard from '../components/ProxyUsageCard';
import { useSocket } from '../hooks/useSocket';
import { useCanWrite } from '../hooks/useCanWrite';
import { useRowsHeight } from '../hooks/useRowsHeight';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { format, formatDistanceToNow } from 'date-fns';
import type { Device, DeviceEvent } from '../types';
import { fleetStatus } from '../utils/fleetStatus';
import { fleetActionSummary, followBackupRun, type FleetActionSummary } from '../utils/fleetAction';
import { escapeHtml } from '../utils/escapeHtml';
import { useOsmMap } from '../hooks/useOsmMap';
import { siteMapView } from '../utils/siteMapView';
import DeviceTypePill from '../components/devices/DeviceTypePill';
import { byAttention, CARD_ROWS } from '../utils/deviceCards';
import { filterDevices } from '../utils/devicePicker';
import { commonPrefix, shortName, sortCapacity, loadColor, loadText, memText, memHint, capacityGrid, CAPACITY_NARROW_PX } from '../utils/capacityCard';
import { countFindings } from '../utils/securityFindings';
import { useElementWidth } from '../hooks/useElementWidth';
import { chartTooltip } from '../components/common/chartTooltip';
import UpdateCommands from '../components/UpdateCommands';

// ─── Primitives ───────────────────────────────────────────────────────────────

function StatusDot({ color = 'var(--good)', glow = false, size = 6, healthy = false }: {
  color?: string; glow?: boolean; size?: number;
  /** Everything's healthy: the vibrant green that pulses (index.css). */
  healthy?: boolean;
}) {
  if (healthy) {
    return (
      <span className="health-pulse"
        style={{ width: size, height: size, borderRadius: 999, display: 'inline-block', flexShrink: 0,
          ['--pulse-spread' as string]: `${Math.round(size * 0.8)}px` }} />
    );
  }
  return (
    <span
      style={{
        width: size, height: size, borderRadius: 999, display: 'inline-block',
        background: color, flexShrink: 0,
        boxShadow: glow ? `0 0 0 2px ${color}33, 0 0 8px ${color}88` : 'none',
      }}
    />
  );
}

function Sparkline({ data, w = 120, h = 24, color = 'var(--accent)', area = true }: {
  data: number[]; w?: number; h?: number; color?: string; area?: boolean;
}) {
  if (data.length < 2) return null;
  const max = Math.max(...data), min = Math.min(...data);
  const range = max - min || 1;
  const pts = data.map((v, i) => [
    (i / (data.length - 1)) * w,
    h - ((v - min) / range) * (h - 2) - 1,
  ]);
  const d = 'M' + pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' L');
  const areaD = d + ` L ${w},${h} L 0,${h} Z`;
  return (
    <svg width={w} height={h} style={{ display: 'block', overflow: 'visible' }}>
      {area && (
        <path d={areaD} fill={color} fillOpacity="0.12" stroke="none" />
      )}
      <path d={d} fill="none" stroke={color} strokeWidth="1.4" />
    </svg>
  );
}

/**
 * A device's CPU over 24 hours, 48 half-hour peaks on a fixed 0–100 scale (#368).
 * Gaps in polling break the line. The dashed line is the 75 % warning level,
 * the dot the day's peak.
 */
function CpuTrend({ points = [], w = 96, h = 22 }: { points?: (number | null)[]; w?: number; h?: number }) {
  const known = points.filter((v): v is number => v !== null);
  if (points.length < 2 || known.length < 2) return <span style={{ display: 'block', width: w, height: h }} />;
  const x = (i: number) => 1 + (i * (w - 2)) / (points.length - 1);
  const y = (v: number) => h - 2 - (Math.min(100, v) / 100) * (h - 4);
  let line = '';
  let area = '';
  let run: [number, number][] = [];
  const close = () => {
    if (run.length > 1) area += `M${x(run[0][0]).toFixed(1)},${h} ${run.map(([i, v]) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} L${x(run[run.length - 1][0]).toFixed(1)},${h}Z `;
    run = [];
  };
  points.forEach((v, i) => {
    if (v === null) { close(); return; }
    line += `${run.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
    run.push([i, v]);
  });
  close();
  const peak = Math.max(...known);
  const pk = points.indexOf(peak);
  return (
    <svg width={w} height={h} aria-hidden style={{ display: 'block' }}>
      <line x1={0} x2={w} y1={y(75)} y2={y(75)} stroke="var(--warn)" strokeOpacity={0.35} strokeDasharray="2 2" />
      <path d={area} fill="var(--accent)" fillOpacity={0.08} />
      <path d={line} fill="none" stroke="var(--accent)" strokeOpacity={0.7} strokeWidth={1.3} />
      <circle cx={x(pk)} cy={y(peak)} r={2} fill="var(--ink-3)" />
    </svg>
  );
}

// ─── Device Locations Map ─────────────────────────────────────────────────────


/** What a pin on the dashboard map shows. */
interface DevicePin { name: string; status: string; lat: number; lng: number; address: string | null }

function DeviceLocationsMap({ devices }: { devices: Device[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Devices without their own location sit at their site's (#167).
  const mapped = useMemo(() =>
    devices.filter(d => d.effective_location?.lat != null && d.effective_location?.lng != null),
    [devices]
  );
  // When the devices on the map that have a site are all in one, and it has a
  // zoom of its own (#362), the map opens at that zoom, on the site's pin when
  // it has one, instead of fitting the devices. Devices without a site don't
  // stop it (Ron: a pin and a zoom should show wherever the site's devices do).
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 300_000 });
  const siteView = useMemo(() => siteMapView(mapped, sites), [mapped, sites]);

  // The device list comes again every 30 s and on every live status change,
  // as new objects with mostly the same content. The map is made once; the
  // pins are redrawn only when what they show changes, and the view is fitted
  // only when where they are changes, so a refresh doesn't reload the map or
  // undo the reader's pan and zoom.
  const pinsKey = JSON.stringify(mapped.map((d): DevicePin => ({
    name: d.name, status: d.status,
    lat: Number(d.effective_location!.lat), lng: Number(d.effective_location!.lng),
    address: d.effective_location?.address ?? null,
  })));
  const placesKey = JSON.stringify({
    at: mapped.map((d) => [Number(d.effective_location!.lat), Number(d.effective_location!.lng)]),
    siteView,
  });
  const map = useOsmMap(containerRef, mapped.length > 0);
  const fitted = useRef<{ map: L.Map; places: string } | null>(null);

  useEffect(() => {
    if (!map) return;
    const pins = JSON.parse(pinsKey) as DevicePin[];
    const layer = L.layerGroup().addTo(map);

    const groups = new Map<string, DevicePin[]>();
    for (const d of pins) {
      const key = `${d.lat.toFixed(6)},${d.lng.toFixed(6)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(d);
    }

    const markers: L.Layer[] = [];
    groups.forEach((groupDevices) => {
      const { lat, lng } = groupDevices[0];
      const count = groupDevices.length;
      const hasOffline = groupDevices.some(d => d.status === 'offline');
      const colorHex = hasOffline ? '#f08a8a' : '#c1f17e';

      const deviceRows = groupDevices.map(d => {
        const c = d.status === 'online' ? '#8de08a' : '#f08a8a';
        return `<b>${escapeHtml(d.name)}</b>&nbsp;<span style="color:${c};font-size:11px">● ${escapeHtml(d.status)}</span>`;
      }).join('<br/>');
      const addr = groupDevices[0].address;
      const address = addr
        ? `<br/><span style="color:#8a877e;font-size:11px">${escapeHtml(addr)}</span>`
        : '';
      const tooltipHtml = groupDevices.map(d =>
        `${d.status === 'online' ? '●' : '○'} ${escapeHtml(d.name)}`
      ).join('<br/>');

      let marker: L.Layer;
      if (count === 1) {
        marker = L.circleMarker([lat, lng], {
          radius: 9, color: '#fff', weight: 2, fillColor: colorHex, fillOpacity: 0.9,
        }).bindPopup(deviceRows + address).bindTooltip(tooltipHtml, { direction: 'top', offset: [0, -10] });
      } else {
        const size = count > 9 ? 32 : 28, half = size / 2;
        const icon = L.divIcon({
          className: '',
          html: `<div style="background:${colorHex};color:#0e0f12;border:2px solid #fff;border-radius:50%;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;box-shadow:0 0 0 4px ${colorHex}33,0 0 12px ${colorHex}88;cursor:pointer">${count}</div>`,
          iconSize: [size, size], iconAnchor: [half, half], popupAnchor: [0, -half],
        });
        marker = L.marker([lat, lng], { icon })
          .bindPopup(deviceRows + address).bindTooltip(tooltipHtml, { direction: 'top' });
      }
      marker.addTo(layer);
      markers.push(marker);
    });

    if (fitted.current?.map !== map || fitted.current.places !== placesKey) {
      fitted.current = { map, places: placesKey };
      const { siteView: view } = JSON.parse(placesKey) as { siteView: ReturnType<typeof siteMapView> };
      if (view) {
        map.setView(view.center ?? L.featureGroup(markers).getBounds().getCenter(), view.zoom);
      } else if (markers.length === 1) {
        map.setView([pins[0].lat, pins[0].lng], 13);
      } else {
        map.fitBounds(L.featureGroup(markers).getBounds(), { padding: [40, 40] });
      }
    }
    return () => { layer.remove(); };
  }, [map, pinsKey, placesKey]);

  if (mapped.length === 0) {
    return (
      <div className="flex items-center justify-center text-sm" style={{ height: 220, color: 'var(--ink-4)' }}>
        No locations yet. Add an address to a site, or to a device under Overview › Physical Details
      </div>
    );
  }
  return <div ref={containerRef} style={{ height: 220, width: '100%', borderRadius: 8 }} />;
}

// ─── Health Bar ───────────────────────────────────────────────────────────────

function HealthBar({
  summary, wirelessCount, clientSparkline,
}: {
  summary: { devices: { total: number; online: number; offline: number }; clients: { active: number; total: number }; alerts: { critical: number; warning: number }; availability?: { fleetUptimePct30d: number; reboots30d?: number; intermittentExcluded?: number } } | undefined;
  wirelessCount: number;
  clientSparkline: number[];
}) {
  const navigate = useNavigate();
  const status = fleetStatus(summary?.devices);
  const alertsHref = (summary?.alerts.critical ?? 0) > 0 ? '/events?severity=error'
    : (summary?.alerts.warning ?? 0) > 0 ? '/events?severity=warning' : null;
  const reachFraction = summary?.devices.total
    ? (summary.devices.online / summary.devices.total)
    : 1;

  return (
    <div className="card" style={{ padding: '18px 22px' }}>
      <div className="flex flex-wrap items-center gap-7">
        {/* Status block */}
        <div className="flex items-center gap-3 flex-shrink-0">
          <div
            className="w-9 h-9 rounded-[8px] flex items-center justify-center flex-shrink-0"
            style={{ background: status.tone === 'good' ? 'rgb(var(--healthy-rgb) / 0.14)' : 'var(--accent-soft)' }}
          >
            <StatusDot
              healthy={status.tone === 'good'}
              color={status.tone === 'warn' ? 'var(--warn)' : 'var(--ink-4)'}
              glow size={10}
            />
          </div>
          <div>
            <div className="text-[14px] font-semibold" style={{ color: 'var(--ink)' }}>
              {status.headline}
            </div>
            <div className="text-[12px]" style={{ color: 'var(--ink-3)' }}>
              {summary?.devices.online ?? 0} of {summary?.devices.total ?? 0} reachable
              {(summary?.alerts.critical ?? 0) > 0 && (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="underline hover:no-underline"
                    onClick={() => navigate('/events?severity=error')}
                    title="Show the error events from the last 24 hours"
                  >
                    {summary!.alerts.critical} critical alert{summary!.alerts.critical === 1 ? '' : 's'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Reachability bar */}
        <div className="flex-1 min-w-[120px]" style={{ paddingLeft: 20, borderLeft: '1px solid var(--line)' }}>
          <div className="flex justify-between text-[11px] mb-[6px]" style={{ color: 'var(--ink-3)' }}>
            <span>Reachability</span>
            <span className="mono">{summary?.devices.online ?? 0}/{summary?.devices.total ?? 0} online</span>
          </div>
          <div className="rounded-full overflow-hidden" style={{ height: 8, background: 'var(--surface-3)' }}>
            <div
              className="h-full rounded-full transition-all duration-700"
              style={{
                width: `${reachFraction * 100}%`,
                background: reachFraction === 1 ? 'var(--accent)' : reachFraction > 0.5 ? 'var(--warn)' : 'var(--bad)',
              }}
            />
          </div>
        </div>

        {/* Mini-stats */}
        {[
          {
            label: 'Active Clients',
            value: String(summary?.clients.active ?? '—'),
            spark: clientSparkline,
            color: 'var(--accent)',
          },
          {
            label: 'Wireless',
            value: String(wirelessCount ?? '—'),
            spark: [] as number[],
            color: 'var(--info)',
          },
          {
            label: 'Alerts 24h',
            value: (summary?.alerts.critical ?? 0) > 0
              ? `${summary!.alerts.critical} critical`
              : (summary?.alerts.warning ?? 0) > 0
              ? `${summary!.alerts.warning} warn`
              : 'none',
            spark: [] as number[],
            color: (summary?.alerts.critical ?? 0) > 0 ? 'var(--bad)' : 'var(--ink-3)',
            href: alertsHref,
          },
          {
            // Availability, not time since boot (#326), with the reboots the
            // polls were too slow to see as outages.
            label: 'Availability 30d',
            title: 'Share of the last 30 days the manager could reach your devices. A device’s Uptime is time since it last booted.'
              + ((summary?.availability?.intermittentExcluded ?? 0) > 0
                ? ` Not counted: ${summary!.availability!.intermittentExcluded} device${summary!.availability!.intermittentExcluded === 1 ? '' : 's'} expected to go offline at times.`
                : ''),
            value: summary?.availability != null
              ? `${summary.availability.fleetUptimePct30d.toFixed(1)}%`
              : '—',
            sub: (summary?.availability?.reboots30d ?? 0) > 0
              ? `${summary!.availability!.reboots30d} reboot${summary!.availability!.reboots30d === 1 ? '' : 's'}`
              : undefined,
            spark: [] as number[],
            color: (summary?.availability?.fleetUptimePct30d ?? 100) >= 99 ? 'var(--accent)' : (summary?.availability?.fleetUptimePct30d ?? 100) >= 95 ? 'var(--warn)' : 'var(--bad)',
          },
        ].map(({ label, value, spark, color, title, sub, href }: { label: string; value: string; spark: number[]; color: string; title?: string; sub?: string; href?: string | null }) => (
          <div
            key={label}
            role={href ? 'link' : undefined}
            tabIndex={href ? 0 : undefined}
            title={title ?? (href ? 'Show these events' : undefined)}
            onClick={href ? () => navigate(href) : undefined}
            onKeyDown={href ? (e) => { if (e.key === 'Enter') navigate(href); } : undefined}
            className={href ? 'cursor-pointer hover:opacity-80' : undefined}
            style={{ minWidth: 110, paddingLeft: 20, borderLeft: '1px solid var(--line)' }}
          >
            <div className="text-[11px] mb-[2px]" style={{ color: 'var(--ink-3)' }}>{label}</div>
            <div className="text-[18px] font-semibold num-tab mb-[4px]" style={{ color: 'var(--ink)' }}>{value}</div>
            {sub && <div className="text-[11px] -mt-[2px] mb-[2px]" style={{ color: 'var(--ink-3)' }}>{sub}</div>}
            {spark.length >= 2 && <Sparkline data={spark} w={100} h={18} color={color} />}
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Summary View ─────────────────────────────────────────────────────────────

// Cap the number of bars so they render as readable columns instead of hairline
// slivers on dense ranges. Strides through the series (a point-in-time client
// gauge, so sampling preserves the trend) and always keeps the latest point.
function downsample<T>(arr: T[], max: number): T[] {
  if (arr.length <= max) return arr;
  const step = Math.ceil(arr.length / max);
  const out: T[] = [];
  for (let i = 0; i < arr.length; i += step) out.push(arr[i]);
  const last = arr[arr.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function SummaryView(props: Record<string, any>) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  // Privacy switch for map tiles and geocoding (#106). Read here because this
  // card renders a map unprompted, unlike the device page where the operator
  // has navigated to a location panel.
  const { data: appSettings } = useQuery({
    queryKey: ['app-settings'],
    queryFn: () => settingsApi.get().then(r => r.data),
    staleTime: 300_000,
  });
  // Off until settings have loaded (outside review U6): unknown used to count as on,
  // so a Dark Site install fetched map tiles and geocoding before, or without, the setting.
  const mapsEnabled = appSettings !== undefined && appSettings['maps_enabled'] !== false;

  const { summary, devices, wirelessCount, clientSparkline, clientsOverTime,
    chartRange, setChartRange, topClients, topClientsError, usingNetflowTop, recentEvents, severities, toggleSeverity, navigate } = props;
  const formatBytes = (bytes: number) => {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
    if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const deviceTypeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const d of devices as Device[]) {
      const t = d.device_type || 'other';
      counts[t] = (counts[t] || 0) + 1;
    }
    return counts;
  }, [devices]);

  const typeConfig: Record<string, { label: string; color: string }> = {
    switch:      { label: 'Switches',    color: 'var(--accent)' },
    wireless_ap: { label: 'Wireless APs', color: 'var(--info)' },
    wisp:        { label: 'Wireless Systems', color: 'var(--warn)' },
    router:      { label: 'Routers',     color: 'var(--violet)' },
  };

  // Bars over a category axis fill their slots (thick, minimal gaps) rather than
  // sitting as thin fixed-width marks on a continuous time axis. Downsample to
  // keep them chunky even on long ranges.
  // Five devices show and the rest scroll, so this card stays near the height
  // of Connected Clients beside it.
  const [deviceListRef, deviceListPx] = useRowsHeight(5, 46, 1);
  const cardDevices = byAttention(devices as Device[]).slice(0, CARD_ROWS);

  const chartData = downsample(clientsOverTime as { ts: number; value: number }[], 60);
  const tickEvery = Math.max(0, Math.ceil(chartData.length / 6) - 1);

  return (
    <div className="space-y-4">
      <HealthBar
        summary={summary}
        wirelessCount={wirelessCount}
        clientSparkline={clientSparkline}
      />

      {/* Main grid: clients chart + devices list */}
      {/* Side by side from lg up; stacked on a phone, where both squeezed. */}
      <div className="grid gap-4 grid-cols-1 lg:grid-cols-[1.6fr_1fr]">
        {/* Clients chart: grows to the height of the Devices card beside it */}
        <div className="card flex flex-col" style={{ padding: '16px 18px' }}>
          <div className="flex items-baseline justify-between mb-3">
            <div>
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Connected Clients</div>
              <div className="mono text-[11px]" style={{ color: 'var(--ink-3)' }}>last {chartRange} · 5min buckets</div>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-[22px] font-semibold num-tab" style={{ color: 'var(--ink)' }}>
                {summary?.clients.active ?? '—'}
              </span>
              <div className="flex gap-1">
                {(['1h', '6h', '24h', '7d'] as const).map((r) => (
                  <button
                    key={r}
                    onClick={() => {
                      setChartRange(r);
                      localStorage.setItem('dashboard:chart-range', r);
                    }}
                    className="mono text-[11px] px-[8px] py-[3px] rounded-[5px] transition-colors"
                    style={{
                      background: chartRange === r ? 'var(--surface-3)' : 'transparent',
                      color: chartRange === r ? 'var(--ink)' : 'var(--ink-3)',
                      border: '1px solid var(--line)',
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {clientsOverTime.length > 0 ? (
            <div className="flex-1" style={{ minHeight: 180 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }} barCategoryGap="12%">
                <CartesianGrid strokeDasharray="3 3" stroke="var(--line-soft)" vertical={false} />
                <XAxis
                  dataKey="ts"
                  tick={{ fontSize: 10, fontFamily: "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace" }}
                  interval={tickEvery}
                  minTickGap={20}
                  tickFormatter={(t) => chartRange === '7d' ? format(new Date(t as number), 'MMM d') : formatTime(new Date(t as number))}
                />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip
                  cursor={{ fill: 'var(--surface-3)', opacity: 0.4 }}
                  formatter={(v) => [Number(v), 'Clients']}
                  labelFormatter={(t) => formatDateTime(new Date(t as number), { year: undefined })}
                  {...chartTooltip}
                />
                <Bar dataKey="value" fill="var(--accent)" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[13px]" style={{ minHeight: 180, color: 'var(--ink-4)' }}>
              No data yet — metrics appear after devices are polled
            </div>
          )}
        </div>

        {/* Compact devices list */}
        <div className="card" style={{ padding: '16px 18px' }}>
          <div className="flex items-baseline justify-between mb-3">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Devices</div>
            <button
              onClick={() => navigate('/devices')}
              className="text-[11px] transition-colors"
              style={{ color: 'var(--ink-3)' }}
            >
              Manage →
            </button>
          </div>
          {/* A large fleet gets the devices needing attention, not a page of
              names (#303). */}
          <div ref={deviceListRef} className="space-y-[1px] overflow-y-auto" style={{ maxHeight: deviceListPx }}>
            {cardDevices.map((d) => (
              <div
                key={d.id}
                className="flex items-center gap-[10px] px-[6px] py-[7px] rounded-[5px] cursor-pointer transition-colors"
                style={{ color: 'var(--ink)' }}
                onClick={() => navigate(`/devices/${d.id}`)}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-3)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <StatusDot
                  color={d.status === 'online' ? 'var(--good)' : d.status === 'offline' ? 'var(--bad)' : 'var(--ink-4)'}
                  glow={d.status === 'online'}
                  size={6}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium truncate">{d.name}</div>
                  <div className="mono text-[10.5px] truncate" style={{ color: 'var(--ink-3)' }}>{d.model}</div>
                </div>
                <div className="mono text-[11px] flex items-center gap-1" style={{ color: d.firmware_update_available ? 'var(--warn)' : 'var(--ink-3)' }}>
                  {d.firmware_update_available && <span>↑</span>}
                  {d.ros_version}
                </div>
                <DeviceTypePill type={d.device_type} />
              </div>
            ))}
          </div>
          {(devices as Device[]).length > CARD_ROWS && (
            <button
              onClick={() => navigate('/devices')}
              className="mt-2 w-full text-left px-[6px] text-[11.5px]"
              style={{ color: 'var(--ink-3)' }}
            >
              {CARD_ROWS} of {(devices as Device[]).length}, offline and updates first · <span style={{ color: 'var(--accent)' }}>View all →</span>
            </button>
          )}
        </div>
      </div>

      {/* Proxy usage — renders nothing unless a container proxy has logged connections. */}
      <ProxyUsageCard />

      {/* Second row: Mix + Top talkers + Activity */}
      <div className="grid gap-4 grid-cols-1 lg:grid-cols-[1fr_1.2fr_1fr]">
        {/* Device mix */}
        <div className="card" style={{ padding: '16px 18px' }}>
          <div className="text-[13px] font-semibold mb-3" style={{ color: 'var(--ink)' }}>Mix</div>
          <div className="space-y-[10px]">
            {Object.entries(typeConfig).map(([type, { label, color }]) => {
              const count = deviceTypeCounts[type] ?? 0;
              const frac = (devices as Device[]).length ? count / (devices as Device[]).length : 0;
              return (
                <div key={type}>
                  <div className="flex justify-between text-[12px] mb-[5px]">
                    <span style={{ color: 'var(--ink-2)' }}>{label}</span>
                    <span className="mono num-tab" style={{ color: 'var(--ink-3)' }}>{count}</span>
                  </div>
                  <div className="rounded-full overflow-hidden" style={{ height: 4, background: 'var(--surface-3)' }}>
                    <div className="h-full rounded-full" style={{ width: `${frac * 100}%`, background: color }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Top talkers — NetFlow-backed (same numbers as the Traffic page) when
            the collector has data; otherwise device-reported connection counters. */}
        <div className="card" style={{ padding: '16px 18px' }}>
          <div className="flex items-baseline justify-between mb-3">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Top Talkers</div>
            <span
              className="mono text-[11px]"
              style={{ color: 'var(--ink-3)' }}
              title={usingNetflowTop
                ? 'Measured by the NetFlow collector over the last 24 hours'
                : 'Device-reported counters since each client connected (enable NetFlow for time-windowed data)'}
            >
              {usingNetflowTop ? 'by bytes · 24h' : 'since connection'}
            </span>
          </div>
          {(topClients as { mac_address: string; hostname?: string; total_bytes: number }[]).length > 0 ? (
            <div className="space-y-[1px]">
              {(topClients as { mac_address: string; hostname?: string; total_bytes: number }[]).slice(0, 5).map((c, i) => {
                const maxB = (topClients as { total_bytes: number }[])[0]?.total_bytes ?? 1;
                const label = c.hostname || c.mac_address;
                const isRealMac = c.mac_address !== 'unknown' && c.mac_address !== 'other';
                return (
                  <div
                    key={c.mac_address}
                    className="grid items-center gap-[10px]"
                    style={{ gridTemplateColumns: '16px 1fr 70px', padding: '5px 0', cursor: isRealMac ? 'pointer' : 'default' }}
                    onClick={() => isRealMac && navigate(`/clients/${encodeURIComponent(c.mac_address)}`)}
                    title={isRealMac ? `${c.mac_address} — open client` : undefined}
                  >
                    <span className="mono text-[10px] num-tab text-right" style={{ color: 'var(--ink-4)' }}>
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      {/* Cut only where the row runs out of room, not at a fixed length. */}
                      <div className="mono text-[11.5px] truncate mb-[3px]" style={{ color: 'var(--ink)' }} title={label}>
                        {label}
                      </div>
                      <div className="rounded-full overflow-hidden" style={{ height: 3, background: 'var(--surface-3)' }}>
                        <div className="h-full rounded-full" style={{ width: `${(c.total_bytes / maxB) * 100}%`, background: 'var(--accent)' }} />
                      </div>
                    </div>
                    <span className="mono num-tab text-right text-[11px]" style={{ color: 'var(--ink-2)' }}>
                      {formatBytes(c.total_bytes)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center justify-center text-[12px]" style={{ height: 80, color: topClientsError ? 'var(--warn, #d97706)' : 'var(--ink-4)' }}>
              {/* An unreadable list isn't an empty one (U5). */}
              {topClientsError ? 'Couldn’t load clients' : 'No active clients'}
            </div>
          )}
        </div>

        {/* Activity */}
        <div className="card" style={{ padding: '16px 18px' }}>
          <div className="flex items-baseline justify-between mb-3">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Activity</div>
            <div className="flex items-center gap-2">
              {(['error', 'warning', 'info'] as const).map((sev) => (
                <label key={sev} className="flex items-center gap-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={severities.has(sev)}
                    onChange={() => toggleSeverity(sev)}
                    className="w-3 h-3 rounded cursor-pointer"
                  />
                  <span className="text-[10px]" style={{
                    color: sev === 'error' ? 'var(--bad)' : sev === 'warning' ? 'var(--warn)' : 'var(--info)',
                  }}>
                    {sev[0].toUpperCase()}
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div>
            {((recentEvents?.events ?? []) as DeviceEvent[]).length > 0 ? (
              ((recentEvents?.events ?? []) as DeviceEvent[]).map((ev, i) => (
                <div
                  key={ev.id}
                  className="grid gap-[10px] py-[5px]"
                  style={{
                    gridTemplateColumns: 'max-content minmax(0, 1fr)',
                    fontSize: 11.5,
                    borderTop: i ? '1px solid var(--line-soft)' : 'none',
                  }}
                >
                  <div className="mono whitespace-nowrap" style={{ color: 'var(--ink-4)' }}>
                    {formatTime(new Date(ev.event_time), { second: '2-digit' })}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-[6px] mb-[2px]">
                      <StatusDot
                        color={ev.severity === 'error' || ev.severity === 'critical' ? 'var(--bad)' : ev.severity === 'warning' ? 'var(--warn)' : 'var(--ink-3)'}
                        size={5}
                      />
                      <span className="mono text-[10.5px] truncate" style={{ color: 'var(--ink-2)' }}>
                        {ev.device_name}
                      </span>
                    </div>
                    <span className="truncate block" style={{ color: 'var(--ink-2)' }}>{ev.message}</span>
                  </div>
                </div>
              ))
            ) : (
              <div className="flex items-center justify-center text-[12px]" style={{ height: 80, color: 'var(--ink-4)' }}>
                No recent events
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Locations map. Gated on maps_enabled, which exists so that operators on
          isolated networks make no third-party tile requests and disclose no
          device locations (#106). The setting covered the device page and the
          sites view but not this card, so the map stayed visible here — the one
          place it is shown without being asked for (#159). */}
      {mapsEnabled && (
      <div className="card" style={{ overflow: 'hidden' }}>
        <div
          className="flex items-center justify-between px-[18px] py-[14px]"
          style={{ borderBottom: '1px solid var(--line)' }}
        >
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Locations</span>
          </div>
          <span className="mono text-[11px]" style={{ color: 'var(--ink-3)' }}>
            {(devices as Device[]).filter(d => d.effective_location?.lat != null).length} of {(devices as Device[]).length} mapped
          </span>
        </div>
        <div style={{ padding: '0 0' }}>
          <DeviceLocationsMap devices={devices as Device[]} />
        </div>
      </div>
      )}
    </div>
  );
}

// ─── Operations View ──────────────────────────────────────────────────────────

function OperationsView({
  summary, devices, navigate,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}) {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const status = fleetStatus(summary?.devices);
  const statusText = status.sentence;
  const statusColor = status.tone === 'warn' ? 'var(--warn)' : 'var(--ink-4)';

  const deviceList = devices as Device[];
  const onlineDevices = deviceList.filter(d => d.status === 'online');

  // Server-aggregated operational insights (attention, capacity, activity)
  const { data: insights } = useQuery({
    queryKey: ['ops-insights'],
    queryFn: () => operationsApi.insights().then(r => r.data),
    refetchInterval: 60_000,
  });
  const thingsToHandle: OpsAttentionItem[] = insights?.attention ?? [];
  const dismissInsight = useMutation({
    mutationFn: (v: { fingerprint: string; hours: number; category?: string; title?: string }) =>
      operationsApi.dismissInsight(v.fingerprint, v.hours, v.category, v.title),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ops-insights'] }),
  });
  // "Had N outages this week": count again from now (#85).
  const resetOutages = useMutation({
    mutationFn: (deviceId: number) => devicesApi.resetOutages(deviceId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ops-insights'] }),
  });
  const capacity: OpsCapacityRow[] = insights?.capacity ?? [];
  const activityAll: OpsActivityItem[] = insights?.activity ?? [];
  // The app's own write requests are audit-log noise from an operations point of
  // view (issue #103). Remembered per browser, since it is a viewing preference.
  const [showRequests, setShowRequests] = useState<boolean>(() => {
    try { return localStorage.getItem('dash.showRequests') === '1'; } catch { return false; }
  });
  const toggleRequests = () => setShowRequests((v) => {
    const next = !v;
    try { localStorage.setItem('dash.showRequests', next ? '1' : '0'); } catch { /* private mode */ }
    return next;
  });
  const activity = showRequests ? activityAll : activityAll.filter(a => a.kind !== 'audit');
  const hiddenRequests = activityAll.length - activity.length;

  // Platform update availability (checked against GitHub, cached server-side)
  // Skipped outright in Dark Site Mode. The server would refuse to contact
  // GitHub anyway; not asking at all keeps the dashboard from implying a check
  // happened.
  const { data: dashSettings } = useQuery({
    queryKey: ['app-settings'],
    queryFn: () => settingsApi.get().then(r => r.data),
    staleTime: 300_000,
  });
  const updateCheckOn = dashSettings?.['update_check_enabled'] !== false;
  const { data: versionInfo } = useQuery({
    queryKey: ['version-check'],
    queryFn: () => systemApi.versionCheck().then(r => r.data),
    staleTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    enabled: updateCheckOn,
  });

  // Fleet security posture rollup (live per-device; cached 5 min, lazy)
  // One request, served from the cache and refreshed a few devices at a time
  // (#302); it used to ask every online device separately.
  const { data: postureAll } = useQuery({
    queryKey: ['ops-security'],
    enabled: onlineDevices.length > 0,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: () => operationsApi.securityPosture().then(r => r.data),
    refetchInterval: (q) => ((q.state.data?.refreshing ?? 0) > 0 ? 5_000 : false),
  });
  const posture = postureAll?.devices;

  // Action state
  const [busy, setBusy] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<FleetActionSummary | null>(null);
  const [pickTerminal, setPickTerminal] = useState(false);
  const [terminalSearch, setTerminalSearch] = useState('');
  // Capacity, Security Posture and Recent Activity each show five rows and
  // scroll for the rest, so every device is in the list without the cards
  // growing down the page (stopping at eight once hid the ninth).
  const [capacityListRef, capacityListPx] = useRowsHeight(5, 34);
  const [postureListRef, postureListPx] = useRowsHeight(5, 18, 6);
  const [activityListRef, activityListPx] = useRowsHeight(5, 52);
  // The card lays out by its own width: in a narrow window the graphs go, not the names (#368).
  const [capacityRef, capacityWidth] = useElementWidth<HTMLDivElement>();
  const capacityNarrow = capacityWidth > 0 && capacityWidth < CAPACITY_NARROW_PX;
  const [terminalDevice, setTerminalDevice] = useState<{ id: number; name: string } | null>(null);

  async function runAction(key: string, fn: () => Promise<string | FleetActionSummary>) {
    setBusy(key); setActionMsg(null);
    try {
      const r = await fn();
      setActionMsg(typeof r === 'string' ? { text: r, tone: 'good', failures: [] } : r);
    } catch (e) {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error).message || 'Action failed';
      setActionMsg({ text: msg, tone: 'bad', failures: [] });
    } finally { setBusy(null); }
  }

  // Every quick action needs write access on the server, so viewers aren't
  // offered them (U10). Backup all and Sync touch every device in view, so
  // they ask first.
  const fleetConfirm = (what: string) => window.confirm(`${what} for all ${onlineDevices.length} online device${onlineDevices.length === 1 ? '' : 's'} in view?`);
  const actions = !canWrite ? [] : [
    { key: 'discovery', label: 'Run discovery', sub: 'Scan ARP / CDP / MNDP', icon: Wifi, color: 'var(--accent)',
      run: () => runAction('discovery', async () => {
        const r = await topologyApi.discover();
        return (r.data as { message?: string })?.message || 'Discovery triggered';
      }) },
    { key: 'backup', label: 'Backup all', sub: `${onlineDevices.length} online`, icon: HardDrive, color: 'var(--info)',
      run: () => fleetConfirm('Back up') && runAction('backup', async () => {
        const { data } = await operationsApi.backupAll();
        const run = await followBackupRun(data, (id) => operationsApi.backupAllRun(id).then((r) => r.data),
          (r) => setActionMsg({ text: `Backing up: ${r.done} of ${r.total} done`, tone: 'info', failures: [] }));
        return fleetActionSummary('Backed up', run);
      }) },
    { key: 'terminal', label: 'Open terminal', sub: 'Pick a device', icon: Terminal, color: 'var(--violet)',
      run: () => { setActionMsg(null); setTerminalSearch(''); setPickTerminal(true); } },
    { key: 'sync', label: 'Sync config', sub: 'Pull latest /export', icon: RefreshCw, color: 'var(--ink-2)',
      run: () => fleetConfirm('Pull the configuration') && runAction('sync', async () => {
        const r = await operationsApi.syncAll();
        qc.invalidateQueries({ queryKey: ['ops-insights'] });
        return fleetActionSummary('Synced', r.data);
      }) },
    { key: 'events', label: 'Tail events', sub: 'Live syslog stream', icon: Activity, color: 'var(--ink-2)',
      run: () => navigate('/events') },
    { key: 'topology', label: 'Open topology', sub: 'Visualize links', icon: GitBranch, color: 'var(--ink-2)',
      run: () => navigate('/topology') },
  ];

  // Security rollup derived values
  const scored = (posture ?? []).filter(p => p.score !== null);
  const avgScore = scored.length ? Math.round(scored.reduce((s, p) => s + (p.score ?? 0), 0) / scored.length) : null;
  const highFindings = (posture ?? []).reduce((s, p) => s + countFindings(p.checks).high, 0);
  const worstDevices = [...scored].sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  const scoreColor = (s: number | null) => s == null ? 'var(--ink-3)' : s >= 85 ? 'var(--good)' : s >= 60 ? 'var(--warn)' : 'var(--bad)';

  // Busiest CPU first; memory counts only once it's high and growing (#368).
  const sortedCapacity = sortCapacity(capacity);
  const CAPACITY_GRID = capacityGrid(capacityNarrow);
  // Fleet strip: two rows of tiles at most, the last one linking to the rest (#303).
  const FLEET_TILES = 10;
  const fleetList = devices as Device[];
  const fleetTiles = fleetList.length > FLEET_TILES ? byAttention(fleetList).slice(0, FLEET_TILES - 1) : fleetList;
  const fleetHidden = fleetList.length - fleetTiles.length;
  const fleetOffline = fleetList.filter((d) => d.status === 'offline').length;
  // A prefix the busiest rows share (01-SITE-ASW) is shown once, not on each
  // row. Taken from those rows, so an out-of-band 99-SITE-MGMT further down
  // the list doesn't cancel it (#368); a row without it shows its whole name.
  const capacityPrefix = commonPrefix(sortedCapacity.slice(0, 8).map((c) => c.name));

  const sevColor = (s: string) => s === 'error' ? 'var(--bad)' : s === 'warn' ? 'var(--warn)' : 'var(--info)';
  const activityIcon = (kind: string) => kind === 'config' ? FileText : kind === 'alert' ? Bell : Activity;

  return (
    <div className="space-y-4">
      {/* Hero status card */}
      <div className="card relative overflow-hidden" style={{ padding: '32px 36px' }}>
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ background: 'radial-gradient(circle at 95% 0%, rgba(193,241,126,0.06), transparent 60%)' }}
        />
        <div className="relative flex flex-wrap items-center gap-8">
          <div className="flex items-center gap-5">
            <div
              className="w-16 h-16 rounded-[14px] flex items-center justify-center flex-shrink-0"
              style={{ background: status.tone === 'good'
                ? 'radial-gradient(circle, rgb(var(--healthy-rgb) / 0.22), transparent)'
                : 'radial-gradient(circle, rgba(193,241,126,0.2), transparent)' }}
            >
              <StatusDot healthy={status.tone === 'good'} color={statusColor} glow size={20} />
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-[0.1em] mb-[6px]" style={{ color: 'var(--ink-3)' }}>Network status</div>
              <div className="text-[32px] font-semibold leading-none" style={{ color: 'var(--ink)', letterSpacing: '-0.02em' }}>
                {statusText}
              </div>
              <div className="text-[13px] mt-[6px]" style={{ color: 'var(--ink-3)' }}>
                {summary?.devices.online ?? 0} of {summary?.devices.total ?? 0} devices reachable
                {(summary?.alerts.warning ?? 0) > 0 && ` · ${summary!.alerts.warning} warning${summary!.alerts.warning !== 1 ? 's' : ''}`}
              </div>
            </div>
          </div>
          <div className="ml-auto flex gap-6">
            {[
              { label: 'CLIENTS', value: String(summary?.clients.active ?? '—'), color: 'var(--accent)' },
              { label: 'DEVICES', value: `${summary?.devices.online ?? '—'}/${summary?.devices.total ?? '—'}`, color: 'var(--info)' },
              { label: 'ALERTS', value: String((summary?.alerts.critical ?? 0) + (summary?.alerts.warning ?? 0)), color: (summary?.alerts.critical ?? 0) > 0 ? 'var(--bad)' : 'var(--ink-3)' },
            ].map(({ label, value, color }) => (
              <div key={label}>
                <div className="text-[10px] tracking-[0.1em] mb-1" style={{ color: 'var(--ink-4)' }}>{label}</div>
                <div className="text-[22px] font-semibold num-tab" style={{ color }}>{value}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Quick actions — in the header strip, matching the other sections (issue #104) */}
      <div className="flex flex-wrap items-center gap-2">
        {actions.map(({ key, label, icon: Icon, color, run }) => {
          const isBusy = busy === key;
          return (
            <button
              key={key}
              onClick={run}
              disabled={!!busy}
              className="text-[12px] rounded-[6px] px-3 py-[7px] flex items-center gap-2 transition-colors disabled:opacity-50"
              style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--ink-2)' }}
              onMouseEnter={(e) => { if (!busy) e.currentTarget.style.background = 'var(--surface-3)'; }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
            >
              {isBusy
                ? <RefreshCw className="w-3.5 h-3.5 animate-spin" style={{ color }} />
                : <Icon className="w-3.5 h-3.5" style={{ color }} />}
              {label}
            </button>
          );
        })}
        {actionMsg && (
          <span className="text-[11.5px] ml-1"
                style={{ color: `var(--${actionMsg.tone})` }}>
            {actionMsg.text}
          </span>
        )}
      </div>

      {/* The devices a fleet action didn't reach, and why (#392). */}
      {actionMsg && actionMsg.failures.length > 0 && (
        <div className="card px-4 py-3 text-[12px]" style={{ borderLeft: `3px solid var(--${actionMsg.tone})` }}>
          <div className="flex items-center justify-between gap-3 mb-1.5">
            <span className="font-semibold" style={{ color: 'var(--ink)' }}>
              {actionMsg.failures.length} device{actionMsg.failures.length !== 1 ? 's' : ''} failed
            </span>
            <button onClick={() => setActionMsg(null)} className="text-[11px] opacity-70 hover:opacity-100"
                    style={{ color: 'var(--ink-3)' }}>
              Dismiss
            </button>
          </div>
          <ul className="max-h-48 overflow-y-auto space-y-1">
            {actionMsg.failures.map((f) => (
              <li key={f.id ?? f.name} className="flex gap-2 min-w-0">
                {f.id
                  ? <button onClick={() => navigate(`/devices/${f.id}`)} className="font-medium flex-shrink-0 hover:underline"
                            style={{ color: 'var(--ink)' }}>{f.name}</button>
                  : <span className="font-medium flex-shrink-0" style={{ color: 'var(--ink)' }}>{f.name}</span>}
                <span className="break-words min-w-0" style={{ color: 'var(--ink-2)' }}>{f.error}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Platform update available */}
      {versionInfo?.update_available && versionInfo.latest && (
        <div className="card flex items-center gap-3 px-5 py-[13px]" style={{ borderLeft: '3px solid var(--info)' }}>
          <ArrowUpCircle className="w-[18px] h-[18px] flex-shrink-0" style={{ color: 'var(--info)' }} />
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
              Platform update available — v{versionInfo.latest}
            </div>
            <div className="text-[12px]" style={{ color: 'var(--ink-3)' }}>
              You&apos;re on v{versionInfo.current}. To update, run the line for how you installed it:
              <UpdateCommands className="mt-1" />
            </div>
          </div>
          <a
            href="https://github.com/2GT-Media-Group-LLC/mikrotik-manager/releases"
            target="_blank"
            rel="noreferrer"
            className="text-[12px] font-medium flex-shrink-0 hover:underline"
            style={{ color: 'var(--info)' }}
          >
            Release notes →
          </a>
        </div>
      )}

      {/* Things to handle — genuinely full width. It previously sat as the only
          child of a two-column grid left behind when quick actions moved to the
          header (#104), so it rendered at 57% with an empty column beside it. */}
      <div className="card" style={{ overflow: 'hidden' }}>
          <div
            className="flex items-center gap-[10px] px-5 py-[14px]"
            style={{ borderBottom: '1px solid var(--line)' }}
          >
            <div
              className="w-[18px] h-[18px] rounded-[4px] flex items-center justify-center text-[12px] font-bold flex-shrink-0"
              style={{ background: 'var(--warn)', color: 'var(--accent-fg)' }}
            >!
            </div>
            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Things to Handle</span>
            <span className="mono text-[11px]" style={{ color: 'var(--ink-3)' }}>
              {thingsToHandle.length} item{thingsToHandle.length !== 1 ? 's' : ''}
            </span>
          </div>
          {/* A fleet with a real backlog can generate dozens of these. Capping the
              list and scrolling keeps the card a fixed part of the page instead of
              something that grows without bound and displaces everything below. */}
          <div style={{ maxHeight: 'min(52vh, 460px)', overflowY: 'auto' }}>
          {thingsToHandle.length > 0 ? thingsToHandle.map((item, i) => (
            <div
              key={i}
              className="grid items-start gap-[14px] px-5 py-[14px]"
              style={{
                gridTemplateColumns: '3px 1fr auto',
                borderBottom: i < thingsToHandle.length - 1 ? '1px solid var(--line-soft)' : 'none',
              }}
            >
              <div className="self-stretch rounded-full" style={{ background: sevColor(item.sev), width: 3 }} />
              <div>
                <div className="text-[13.5px] font-medium mb-[3px]" style={{ color: 'var(--ink)' }}>{item.title}</div>
                <div className="text-[12.5px] leading-relaxed" style={{ color: 'var(--ink-2)' }}>{item.body}</div>
              </div>
              {/* Both buttons share the grid's third column. Placed as siblings
                  they made four children in a three-column grid, which wrapped
                  Snooze onto an implicit second row inside the 3px severity
                  column — where it rendered as an unreadable sliver. */}
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  onClick={() => navigate(item.path)}
                  className="text-[11.5px] rounded-[5px] px-3 py-[6px] whitespace-nowrap transition-colors"
                  style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--ink-2)' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-3)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  {item.action} →
                </button>
                {item.resetOutagesDeviceId != null && canWrite && (
                  <button
                    onClick={() => resetOutages.mutate(item.resetOutagesDeviceId!)}
                    disabled={resetOutages.isPending && resetOutages.variables === item.resetOutagesDeviceId}
                    title="Count outages from now on. Uptime figures and history are kept."
                    className="text-[11.5px] rounded-[5px] px-2 py-[6px] whitespace-nowrap transition-colors disabled:opacity-50"
                    style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--ink-3)' }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-3)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    Reset count
                  </button>
                )}
                {/* "Not now" rather than "never": an item that is genuinely resolved
                    stops being generated, so a dismissal is time-boxed (#102). */}
                {item.fingerprint && (
                  <button
                    onClick={() => dismissInsight.mutate({
                      fingerprint: item.fingerprint!, hours: 24,
                      category: item.category, title: item.title,
                    })}
                    // Only the insight being snoozed: one shared flag dimmed
                    // every button in the list at once (#215).
                    disabled={dismissInsight.isPending && dismissInsight.variables?.fingerprint === item.fingerprint}
                    title="Hide this for 24 hours. It returns if it is still true."
                    className="text-[11.5px] rounded-[5px] px-2 py-[6px] whitespace-nowrap transition-colors disabled:opacity-50"
                    style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--ink-3)' }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-3)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    Snooze
                  </button>
                )}
              </div>
            </div>
          )) : (
            <div className="flex items-center justify-center gap-2 py-8" style={{ color: 'var(--ink-3)' }}>
              <StatusDot color="var(--good)" glow size={8} />
              <span className="text-[13px]">Nothing needs attention</span>
            </div>
          )}
          </div>
        {(insights?.dismissedCount ?? 0) > 0 && (
          <div className="px-5 py-2 text-[11.5px]" style={{ color: 'var(--ink-3)', borderTop: '1px solid var(--line-soft)' }}>
            {insights!.dismissedCount} snoozed — they return automatically if still true.
          </div>
        )}
      </div>

      {/* Capacity + Security rollup */}
      {/* Side by side from 1024 px; stacked below, where side by side left the
          capacity card too narrow for its names (#368). */}
      <div className="grid gap-4 grid-cols-1 lg:grid-cols-[1.3fr_1fr]">
        {/* Capacity / health */}
        <div className="card" style={{ overflow: 'hidden' }} ref={capacityRef}>
          <div className="flex items-center gap-2 px-5 py-[14px]" style={{ borderBottom: '1px solid var(--line)' }}>
            <Cpu className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Capacity &amp; Health</span>
            <span className="mono text-[11px] ml-auto" style={{ color: 'var(--ink-3)' }}>busiest CPU first</span>
          </div>
          {sortedCapacity.length === 0 ? (
            <div className="py-8 text-center text-[13px]" style={{ color: 'var(--ink-3)' }}>No resource data yet.</div>
          ) : (
            <div className="px-5 py-3">
              {capacityPrefix && (
                <div className="pb-2 text-[11px]" style={{ color: 'var(--ink-4)' }}>
                  Common prefix{' '}
                  <span className="mono px-1 rounded" style={{ background: 'var(--surface-3)', color: 'var(--ink-3)' }}>{capacityPrefix}</span>
                  {' '}hidden
                </div>
              )}
              <div className="grid items-center gap-x-3 pb-1 mono text-[9px] uppercase tracking-wide"
                style={{ gridTemplateColumns: CAPACITY_GRID, color: 'var(--ink-4)' }}>
                <span>Device</span>{!capacityNarrow && <span>CPU 24h</span>}<span>CPU now</span><span className="text-right">Mem</span>
              </div>
              <div ref={capacityListRef} className="overflow-y-auto -mx-5 px-5" style={{ maxHeight: capacityListPx }}>
              {sortedCapacity.map((c) => (
                // The name opens the device; a metric opens its graph (Ron, #448).
                <div key={c.id}
                  className="w-full text-left grid items-center gap-x-3 py-[5px] group"
                  style={{ gridTemplateColumns: CAPACITY_GRID }}>
                  <button type="button" onClick={() => navigate(`/devices/${c.id}`)} title={c.name} className="min-w-0 text-left">
                    <div className="text-[12.5px] font-medium truncate hover:underline" style={{ color: 'var(--ink)' }}>{shortName(c.name, capacityPrefix)}</div>
                    {c.model && <div className="text-[10.5px] truncate" style={{ color: 'var(--ink-4)' }}>{c.model}</div>}
                  </button>
                  {!capacityNarrow && (
                    <button type="button" onClick={() => navigate(`/devices/${c.id}?tab=graphs&graph=cpu`)}
                      title={`CPU graph${c.cpu_peak_24h != null ? ` · 24h peak ${c.cpu_peak_24h}%` : ''}`} className="min-w-0">
                      <CpuTrend points={c.cpu_series} />
                    </button>
                  )}
                  <button type="button" onClick={() => navigate(`/devices/${c.id}?tab=graphs&graph=cpu`)}
                    title={`CPU graph${c.cpu_peak_24h != null ? ` · 24h peak ${c.cpu_peak_24h}%` : ''}`}
                    className="flex items-center gap-1.5">
                    <div className="relative flex-1 h-1.5 rounded-full" style={{ background: 'var(--surface-3)' }}>
                      <div className="h-full rounded-full" style={{ width: `${Math.min(100, c.cpu)}%`, background: loadColor(c.cpu) }} />
                      {c.cpu_peak_24h != null && c.cpu_peak_24h > c.cpu && (
                        <div className="absolute -top-0.5 w-[1.5px] h-2.5 rounded"
                          style={{ left: `min(${Math.min(100, c.cpu_peak_24h)}%, 100% - 1.5px)`, background: 'var(--ink-4)' }} />
                      )}
                    </div>
                    <span className="mono text-[11px] font-semibold num-tab text-right" style={{ color: loadText(c.cpu), width: 30 }}>{c.cpu}%</span>
                  </button>
                  <button type="button" onClick={() => navigate(`/devices/${c.id}?tab=graphs&graph=memory`)}
                    className="mono text-[11px] num-tab text-right" style={{ color: memText(c.mem_pct) }}
                    title={[memHint(c), 'Memory graph'].filter(Boolean).join(' · ')}>{c.mem_pct}%</button>
                </div>
              ))}
              </div>
              {sortedCapacity.length > 5 && (
                <div className="pt-2 text-[11.5px]" style={{ color: 'var(--ink-3)' }}>
                  {sortedCapacity.length} devices, busiest first: scroll for the rest
                </div>
              )}
            </div>
          )}
        </div>

        {/* Security posture rollup */}
        <button
          onClick={() => navigate('/security')}
          // A button centres its content; stretched to the Capacity card's
          // height, the posture would float mid-card (#368).
          className="card text-left transition-colors flex flex-col justify-start"
          style={{ overflow: 'hidden', padding: 0 }}
          onMouseEnter={(e) => (e.currentTarget.style.borderColor = 'var(--line-strong, var(--line))')}
          onMouseLeave={(e) => (e.currentTarget.style.borderColor = '')}
        >
          <div className="flex items-center gap-2 px-5 py-[14px]" style={{ borderBottom: '1px solid var(--line)' }}>
            <Shield className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Security Posture</span>
            <ChevronRight className="w-4 h-4 ml-auto" style={{ color: 'var(--ink-3)' }} />
          </div>
          <div className="px-5 py-4">
            <div className="flex items-end gap-3 mb-3">
              <span className="text-[34px] font-semibold leading-none num-tab" style={{ color: scoreColor(avgScore) }}>
                {avgScore ?? '—'}
              </span>
              <span className="text-[12px] mb-1" style={{ color: 'var(--ink-3)' }}>
                avg hardening · {scored.length} scanned
              </span>
            </div>
            <div className="flex items-center gap-2 text-[12px] mb-3" style={{ color: highFindings > 0 ? 'var(--bad)' : 'var(--ink-3)' }}>
              <AlertTriangle className="w-3.5 h-3.5" />
              {highFindings} high-severity finding{highFindings !== 1 ? 's' : ''}
            </div>
            {worstDevices.length > 0 && (
              <div ref={postureListRef} className="space-y-1.5 overflow-y-auto" style={{ maxHeight: postureListPx }}>
                {worstDevices.map((d) => (
                  <div key={d.id} className="flex items-center gap-2 text-[12px]">
                    <StatusDot color={scoreColor(d.score)} size={6} />
                    <span className="truncate" style={{ color: 'var(--ink-2)' }}>{d.name}</span>
                    <span className="mono ml-auto num-tab" style={{ color: scoreColor(d.score) }}>{d.score ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </button>
      </div>

      {/* Activity feed */}
      <div className="card" style={{ overflow: 'hidden' }}>
        <div className="flex items-center gap-2 px-5 py-[14px]" style={{ borderBottom: '1px solid var(--line)' }}>
          <Clock className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Recent Activity</span>
          <button
            onClick={toggleRequests}
            className="ml-auto text-[11px]"
            style={{ color: 'var(--ink-3)' }}
            title={showRequests ? 'Hide requests made through this app' : 'Include requests made through this app'}
          >
            {showRequests
              ? 'Hide app requests'
              : `Show app requests${hiddenRequests > 0 ? ` (${hiddenRequests})` : ''}`}
          </button>
        </div>
        {activity.length === 0 ? (
          <div className="py-8 text-center text-[13px]" style={{ color: 'var(--ink-3)' }}>No recent activity.</div>
        ) : (
          <div ref={activityListRef} className="overflow-y-auto" style={{ maxHeight: activityListPx }}>
            {activity.map((a, i) => {
              const Icon = activityIcon(a.kind);
              const color = a.kind === 'alert' ? sevColor(a.sev === 'error' ? 'error' : 'warn') : a.kind === 'config' ? 'var(--info)' : 'var(--ink-3)';
              return (
                <div key={i} className="flex items-start gap-3 px-5 py-[11px]"
                  style={{ borderBottom: i < activity.length - 1 ? '1px solid var(--line-soft)' : 'none' }}>
                  <Icon className="w-3.5 h-3.5 flex-shrink-0 mt-[2px]" style={{ color }} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] truncate" style={{ color: 'var(--ink)' }}>{a.title}</div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--ink-3)' }} title={a.sub}>{a.sub}</div>
                  </div>
                  <span className="mono text-[10.5px] flex-shrink-0" style={{ color: 'var(--ink-4)' }}>
                    {formatDistanceToNow(new Date(a.at), { addSuffix: false })}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Fleet strip */}
      <div className="card" style={{ padding: '18px 20px' }}>
        <div className="flex items-baseline justify-between mb-3">
          <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Fleet</div>
          <span className="mono text-[11px]" style={{ color: 'var(--ink-3)' }}>
            {(devices as Device[]).length} device{(devices as Device[]).length !== 1 ? 's' : ''}
            {fleetOffline > 0 && <span style={{ color: 'var(--bad)' }}> · {fleetOffline} offline</span>}
          </span>
        </div>
        {/* One tile per device stops at two rows; past that, the tiles needing
            attention and a link to the rest (#303). */}
        {/* Up to five across from lg up; two on a phone or tablet. */}
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:[grid-template-columns:var(--fleet-cols)]"
          style={{ '--fleet-cols': `repeat(${Math.min((devices as Device[]).length, 5)}, minmax(0, 1fr))` } as React.CSSProperties}>
          {fleetTiles.map((d) => {
            const hasAlert = d.firmware_update_available || d.routerboard_upgrade_available;
            return (
              <button
                key={d.id}
                onClick={() => navigate(`/devices/${d.id}`)}
                className="text-left rounded-[8px] p-[14px] transition-colors"
                style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-3)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
              >
                <div className="flex items-center gap-2 mb-[10px]">
                  <StatusDot
                    color={d.status === 'online' ? 'var(--good)' : d.status === 'offline' ? 'var(--bad)' : 'var(--warn)'}
                    glow size={6}
                  />
                  <DeviceTypePill type={d.device_type} />
                  {hasAlert && (
                    <span
                      className="ml-auto text-[10px] font-bold px-[5px] py-[1px] rounded-full"
                      style={{ background: 'var(--warn-bg)', color: 'var(--warn)' }}
                    >!</span>
                  )}
                </div>
                <div className="text-[13px] font-semibold truncate mb-[3px]" style={{ color: 'var(--ink)' }}>{d.name}</div>
                <div className="mono text-[10.5px]" style={{ color: 'var(--ink-3)' }}>{d.ros_version}</div>
              </button>
            );
          })}
          {fleetHidden > 0 && (
            <button
              onClick={() => navigate('/devices')}
              className="text-left rounded-[8px] p-[14px] transition-colors flex flex-col justify-center"
              style={{ background: 'transparent', border: '1px dashed var(--line)' }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>+{fleetHidden} more</div>
              <div className="text-[11px]" style={{ color: 'var(--accent)' }}>View all devices →</div>
            </button>
          )}
        </div>
      </div>

      {/* Terminal device picker */}
      {pickTerminal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={() => setPickTerminal(false)}>
          <div className="card w-full max-w-sm" style={{ overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-5 py-[14px]" style={{ borderBottom: '1px solid var(--line)' }}>
              <Terminal className="w-4 h-4" style={{ color: 'var(--violet)' }} />
              <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>Open Terminal — Pick a Device</span>
              <button onClick={() => setPickTerminal(false)} className="ml-auto" style={{ color: 'var(--ink-3)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-2" style={{ borderBottom: '1px solid var(--line)' }}>
              <input
                autoFocus
                value={terminalSearch}
                onChange={(e) => setTerminalSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  const first = filterDevices(deviceList, terminalSearch).find((d) => d.status === 'online');
                  if (first) { setTerminalDevice({ id: first.id, name: first.name }); setPickTerminal(false); }
                }}
                placeholder="Name, address, site or model"
                aria-label="Search devices"
                className="w-full bg-transparent text-[13px] outline-none py-1"
                style={{ color: 'var(--ink)' }}
              />
            </div>
            <div className="max-h-[360px] overflow-y-auto">
              {[...filterDevices(deviceList, terminalSearch)].sort((a, b) => (a.status === 'online' ? 0 : 1) - (b.status === 'online' ? 0 : 1)).map((d) => (
                <button key={d.id} disabled={d.status !== 'online'}
                  onClick={() => { setTerminalDevice({ id: d.id, name: d.name }); setPickTerminal(false); }}
                  className="w-full text-left flex items-center gap-3 px-5 py-[11px] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ borderBottom: '1px solid var(--line-soft)' }}
                  onMouseEnter={(e) => { if (d.status === 'online') e.currentTarget.style.background = 'var(--surface-3)'; }}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                  <StatusDot color={d.status === 'online' ? 'var(--good)' : 'var(--bad)'} size={6} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium truncate" style={{ color: 'var(--ink)' }}>{d.name}</div>
                    <div className="mono text-[10.5px]" style={{ color: 'var(--ink-3)' }}>{d.ip_address}</div>
                  </div>
                  {d.status !== 'online' && <span className="text-[10px]" style={{ color: 'var(--ink-4)' }}>offline</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {terminalDevice && (
        <TerminalModal
          deviceId={terminalDevice.id}
          deviceName={terminalDevice.name}
          onClose={() => setTerminalDevice(null)}
        />
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

/** Device names the update banner lists before "and N more" (#303). */
const BANNER_NAMES = 6;
const ALL_SEVERITIES = ['error', 'warning', 'info'] as const;
const SEVERITY_KEY = 'dashboard:severities';

function loadSeverities(): Set<string> {
  try {
    const saved = localStorage.getItem(SEVERITY_KEY);
    if (saved) return new Set(JSON.parse(saved));
  } catch { /* ignore */ }
  return new Set(ALL_SEVERITIES);
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const deviceRefreshTimer = useRef<number | null>(null);

  const [dashView, setDashView] = useState<'summary' | 'operations'>(() =>
    (localStorage.getItem('dashboard:view') as 'summary' | 'operations') ?? 'summary'
  );
  const [chartRange, setChartRange] = useState<string>(() =>
    localStorage.getItem('dashboard:chart-range') ?? '24h'
  );
  const [severities, setSeverities] = useState<Set<string>>(loadSeverities);
  const [dismissedFirmwareIds, setDismissedFirmwareIds] = useState<number[]>([]);

  const toggleSeverity = (s: string) =>
    setSeverities((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s); else next.add(s);
      localStorage.setItem(SEVERITY_KEY, JSON.stringify([...next]));
      return next;
    });

  const { data: summary } = useQuery({
    queryKey: ['metrics-summary'],
    queryFn: () => metricsApi.summary().then(r => r.data),
    refetchInterval: 30_000,
  });

  const { data: clientsOverTimeRaw = [] } = useQuery({
    queryKey: ['clients-over-time', chartRange],
    queryFn: () => metricsApi.clientsOverTime(chartRange).then(r => r.data),
    refetchInterval: 60_000,
  });
  const clientsOverTime = clientsOverTimeRaw.map(p => ({ ...p, ts: new Date(p.time).getTime() }));

  // Top talkers: prefer NetFlow data (same source as the Traffic page) so the
  // numbers match everywhere; fall back to the device-reported per-connection
  // counters when the collector has no data (e.g. NetFlow disabled).
  const { data: netflowTopClients = [], isLoading: netflowTopLoading } = useQuery({
    queryKey: ['traffic-top-clients', '24h', 8],
    queryFn: () => trafficApi.topClients('24h', 8).then(r => r.data),
    refetchInterval: 60_000,
  });
  const usingNetflowTop = netflowTopClients.length > 0;
  const { data: counterTopClients = [], isError: counterTopError } = useQuery({
    queryKey: ['top-clients'],
    queryFn: () => metricsApi.topClients(8).then(r => r.data),
    refetchInterval: 60_000,
    enabled: !netflowTopLoading && !usingNetflowTop,
  });
  const topClients = usingNetflowTop
    ? netflowTopClients.map((c) => ({
        mac_address: c.mac,
        hostname:
          c.mac === 'unknown' ? 'Unattributed (local)'
          : c.mac === 'other' ? 'Other clients'
          : c.custom_name || c.hostname || c.vendor || undefined,
        total_bytes: c.total_bytes,
      }))
    // The devices' counters, when NetFlow has nothing: named the same way.
    : counterTopClients.map((c) => ({
        mac_address: c.mac_address,
        hostname: c.custom_name || c.hostname || c.vendor || undefined,
        total_bytes: c.total_bytes,
      }));

  const { data: wirelessClientsData } = useQuery({
    queryKey: ['wireless-clients-active'],
    // limit 0: the total alone, without a page of rows or the VLAN list.
    queryFn: () => clientsApi.list({ active: true, client_type: 'wireless', limit: 0 }).then(r => r.data),
    refetchInterval: 30_000,
  });

  const severityParam =
    severities.size === 0 || severities.size === ALL_SEVERITIES.length
      ? undefined
      : [...severities].join(',');

  const { data: recentEvents } = useQuery({
    queryKey: ['events-recent', severityParam],
    queryFn: () => eventsApi.recent({ limit: 5, severity: severityParam }).then(r => r.data),
    refetchInterval: 30_000,
  });

  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then(r => r.data),
    refetchInterval: 30_000,
  });

  useEffect(() => () => {
    if (deviceRefreshTimer.current !== null) window.clearTimeout(deviceRefreshTimer.current);
  }, []);

  // Only the cheap device list follows live updates. Every poll of every device
  // sends clients:updated and events:updated, and refetching the summary, top
  // clients and client list on each one kept the database busy without pause on
  // a large fleet; those refresh on their own interval above, the poll cadence.
  useSocket({
    'device:updated': () => {
      if (deviceRefreshTimer.current !== null) return;
      deviceRefreshTimer.current = window.setTimeout(() => {
        deviceRefreshTimer.current = null;
        void queryClient.invalidateQueries({ queryKey: ['devices'] });
      }, 1_000);
    },
  });

  const devicesWithRosUpdates = devices.filter(
    d => d.firmware_update_available && !dismissedFirmwareIds.includes(d.id)
  );
  const devicesWithRbUpgrades = devices.filter(
    d => d.routerboard_upgrade_available && !dismissedFirmwareIds.includes(d.id)
  );
  const showUpdateBanner = devicesWithRosUpdates.length > 0 || devicesWithRbUpgrades.length > 0;

  // Extract client count sparkline from time-series
  const clientSparkline = useMemo(() => {
    if (clientsOverTime.length < 2) return [];
    const recent = clientsOverTime.slice(-24);
    return recent.map(p => p.value);
  }, [clientsOverTime]);

  const wirelessCount = wirelessClientsData?.total ?? 0;

  return (
    <div className="space-y-4">
      {/* Page header */}
      <div className="flex items-baseline gap-3 flex-wrap">
        <h1 className="text-[28px] font-semibold leading-none" style={{ color: 'var(--ink)', letterSpacing: '-0.01em' }}>
          Dashboard
        </h1>
        <span className="mono text-[11px]" style={{ color: 'var(--ink-3)' }}>
          {devices.length} device{devices.length !== 1 ? 's' : ''}
        </span>
        <div className="ml-auto flex gap-1">
          {(['summary', 'operations'] as const).map((v) => (
            <button
              key={v}
              onClick={() => {
                setDashView(v);
                localStorage.setItem('dashboard:view', v);
              }}
              className="text-[12px] font-medium px-3 py-[5px] rounded-[6px] transition-colors capitalize"
              style={{
                background: dashView === v ? 'var(--surface-3)' : 'transparent',
                color: dashView === v ? 'var(--ink)' : 'var(--ink-3)',
                border: '1px solid var(--line)',
              }}
            >
              {v === 'summary' ? 'Summary' : 'Operations'}
            </button>
          ))}
        </div>
      </div>

      {/* Update banner */}
      {showUpdateBanner && (
        <div
          className="rounded-[8px] px-4 py-3 flex items-start gap-3"
          style={{
            background: 'var(--warn-bg)',
            border: '1px solid var(--warn)',
          }}
        >
          <ArrowUpCircle className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: 'var(--warn)' }} />
          <div className="flex-1 text-[13px] space-y-1" style={{ color: 'var(--ink-2)' }}>
            <span className="font-semibold" style={{ color: 'var(--warn)' }}>Updates Available</span>
            <button onClick={() => navigate('/firmware')} className="ml-3 underline underline-offset-2" style={{ color: 'var(--ink-3)' }}>
              Upgrade several devices
            </button>
            {devicesWithRosUpdates.length > 0 && (
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="font-medium flex items-center gap-1">
                  <ArrowUpCircle className="w-3 h-3" />
                  RouterOS ({devicesWithRosUpdates.length}):
                </span>
                {devicesWithRosUpdates.slice(0, BANNER_NAMES).map((d, i) => (
                  <span key={d.id}>
                    {i > 0 && <span style={{ color: 'var(--ink-3)' }}> · </span>}
                    <button
                      onClick={() => navigate(`/devices/${d.id}?tab=firmware`)}
                      className="underline underline-offset-2"
                    >
                      {d.name}
                      {d.latest_ros_version && <span className="opacity-70"> ({d.latest_ros_version})</span>}
                    </button>
                  </span>
                ))}
                {devicesWithRosUpdates.length > BANNER_NAMES && (
                  <button onClick={() => navigate('/firmware')} className="underline underline-offset-2" style={{ color: 'var(--ink-3)' }}>
                    and {devicesWithRosUpdates.length - BANNER_NAMES} more
                  </button>
                )}
              </div>
            )}
            {devicesWithRbUpgrades.length > 0 && (
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="font-medium flex items-center gap-1">
                  <Cpu className="w-3 h-3" />
                  RouterBOOT ({devicesWithRbUpgrades.length}):
                </span>
                {devicesWithRbUpgrades.slice(0, BANNER_NAMES).map((d, i) => (
                  <span key={d.id}>
                    {i > 0 && <span style={{ color: 'var(--ink-3)' }}> · </span>}
                    <button
                      onClick={() => navigate(`/devices/${d.id}?tab=firmware`)}
                      className="underline underline-offset-2"
                    >
                      {d.name}
                      {d.upgrade_firmware_version && <span className="opacity-70"> ({d.upgrade_firmware_version})</span>}
                    </button>
                  </span>
                ))}
                {devicesWithRbUpgrades.length > BANNER_NAMES && (
                  <button onClick={() => navigate('/firmware')} className="underline underline-offset-2" style={{ color: 'var(--ink-3)' }}>
                    and {devicesWithRbUpgrades.length - BANNER_NAMES} more
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            onClick={() => setDismissedFirmwareIds(ids => [
              ...ids,
              ...devicesWithRosUpdates.map(d => d.id),
              ...devicesWithRbUpgrades.map(d => d.id),
            ])}
            className="p-0.5 rounded flex-shrink-0"
            style={{ color: 'var(--warn)' }}
            title="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* View content */}
      {dashView === 'summary' ? (
        <SummaryView
          summary={summary}
          devices={devices}
          wirelessCount={wirelessCount}
          clientSparkline={clientSparkline}
          clientsOverTime={clientsOverTime}
          chartRange={chartRange}
          setChartRange={setChartRange}
          topClients={topClients}
          topClientsError={!usingNetflowTop && counterTopError}
          usingNetflowTop={usingNetflowTop}
          recentEvents={recentEvents}
          severities={severities}
          toggleSeverity={toggleSeverity}
          navigate={navigate}
        />
      ) : (
        <OperationsView
          summary={summary}
          devices={devices}
          navigate={navigate}
        />
      )}
    </div>
  );
}
