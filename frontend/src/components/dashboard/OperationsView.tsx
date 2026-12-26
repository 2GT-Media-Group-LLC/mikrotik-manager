import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import {
  Activity, ArrowUpCircle, Bell, CircleAlert, FileText, GitBranch,
  HardDrive, Info, RefreshCw, Terminal, TriangleAlert, Wifi, X,
} from 'lucide-react';
import { devicesApi, operationsApi, topologyApi } from '../../services/api';
import type { OpsActivityItem, OpsAttentionItem, OpsCapacityRow } from '../../services/api';
import type { Device, MetricsSummary } from '../../types';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRowsHeight } from '../../hooks/useRowsHeight';
import { commonPrefix, shortName, sortCapacity, loadColor, loadText, memText, memHint, capacityGrid, CAPACITY_NARROW_PX } from '../../utils/capacityCard';
import { byAttention } from '../../utils/deviceCards';
import { filterDevices } from '../../utils/devicePicker';
import { fleetActionSummary, followBackupRun, type FleetActionSummary } from '../../utils/fleetAction';
import ResourceTrend from '../common/ResourceTrend';
import DeviceTypePill from '../devices/DeviceTypePill';
import { QuickMaintenanceControl } from '../layout/QuickMaintenance';
import TerminalModal from '../TerminalModal';
import { Empty, Panel, TOUCH } from './Panel';
import StatusBar from './StatusBar';
import StatusDot from './StatusDot';

const SEVERITY = {
  error: { Icon: CircleAlert, color: 'var(--bad)', label: 'Error' },
  warn: { Icon: TriangleAlert, color: 'var(--warn)', label: 'Warning' },
  info: { Icon: Info, color: 'var(--info)', label: 'Info' },
};

const button = `inline-flex min-h-8 items-center gap-2 whitespace-nowrap rounded-md border border-line bg-surface-2 text-xs text-ink-2 transition-colors hover:bg-surface-3 disabled:opacity-50 ${TOUCH}`;
const iconButton = 'flex size-8 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink [@media(pointer:coarse)]:size-11';

export default function OperationsView({ summary, devices }: { summary?: MetricsSummary; devices: Device[] }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const onlineDevices = devices.filter(d => d.status === 'online');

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
  const requests = activityAll.filter(a => a.kind === 'audit').length;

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
  const [capacityListRef, capacityListPx] = useRowsHeight(5, 44);
  const [postureListRef, postureListPx] = useRowsHeight(5, 32);
  const [activityListRef, activityListPx] = useRowsHeight(5, 54, 1);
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
    { key: 'discovery', label: 'Run discovery', icon: Wifi,
      run: () => runAction('discovery', async () => {
        const r = await topologyApi.discover();
        return (r.data as { message?: string })?.message || 'Discovery triggered';
      }) },
    { key: 'backup', label: 'Backup all', icon: HardDrive,
      run: () => fleetConfirm('Back up') && runAction('backup', async () => {
        const { data } = await operationsApi.backupAll();
        const run = await followBackupRun(data, (id) => operationsApi.backupAllRun(id).then((r) => r.data),
          (r) => setActionMsg({ text: `Backing up: ${r.done} of ${r.total} done`, tone: 'info', failures: [] }));
        return fleetActionSummary('Backed up', run);
      }) },
    { key: 'terminal', label: 'Open terminal', icon: Terminal,
      run: () => { setActionMsg(null); setTerminalSearch(''); setPickTerminal(true); } },
    { key: 'sync', label: 'Sync config', icon: RefreshCw,
      run: () => fleetConfirm('Pull the configuration') && runAction('sync', async () => {
        const r = await operationsApi.syncAll();
        qc.invalidateQueries({ queryKey: ['ops-insights'] });
        return fleetActionSummary('Synced', r.data);
      }) },
    { key: 'events', label: 'Tail events', icon: Activity,
      run: () => navigate('/events') },
    { key: 'topology', label: 'Open topology', icon: GitBranch,
      run: () => navigate('/topology') },
  ];

  // Security rollup derived values
  const scored = (posture ?? []).filter(p => p.score !== null);
  const avgScore = scored.length ? Math.round(scored.reduce((s, p) => s + (p.score ?? 0), 0) / scored.length) : null;
  const highFindings = (posture ?? []).reduce((s, p) => s + p.checks.filter(c => c.severity === 'high').length, 0);
  const worstDevices = [...scored].sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  const scoreColor = (s: number | null) => s == null ? 'var(--ink-3)' : s >= 85 ? 'var(--good)' : s >= 60 ? 'var(--warn)' : 'var(--bad)';

  // Busiest CPU first; memory counts only once it's high and growing (#368).
  const sortedCapacity = sortCapacity(capacity);
  const CAPACITY_GRID = capacityGrid(capacityNarrow);
  // Fleet strip: two rows of tiles at most, the last one linking to the rest (#303).
  const FLEET_TILES = 10;
  const fleetTiles = devices.length > FLEET_TILES ? byAttention(devices).slice(0, FLEET_TILES - 1) : devices;
  const fleetHidden = devices.length - fleetTiles.length;
  const fleetOffline = devices.filter((d) => d.status === 'offline').length;
  // A prefix the busiest rows share (01-SITE-ASW) is shown once, not on each
  // row. Taken from those rows, so an out-of-band 99-SITE-MGMT further down
  // the list doesn't cancel it (#368); a row without it shows its whole name.
  const capacityPrefix = commonPrefix(sortedCapacity.slice(0, 8).map((c) => c.name));

  return (
    <div className="space-y-4">
      <StatusBar summary={summary} compact />

      <div className="flex flex-wrap items-center gap-2">
        {actions.map(({ key, label, icon: Icon, run }) => (
          <button key={key} type="button" onClick={run} disabled={!!busy} className={`${button} px-3`}>
            {busy === key ? <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" /> : <Icon className="size-3.5" aria-hidden="true" />}
            {label}
          </button>
        ))}
        <QuickMaintenanceControl />
        <span role="status" className="text-xs" style={{ color: actionMsg ? `var(--${actionMsg.tone})` : undefined }}>{actionMsg?.text}</span>
      </div>

      {/* The devices a fleet action didn't reach, and why (#392). */}
      {actionMsg && actionMsg.failures.length > 0 && (
        <div className="card flex items-start gap-3 py-2 pl-5 pr-2 text-[13px]">
          <CircleAlert className="mt-2 size-4 shrink-0" style={{ color: `var(--${actionMsg.tone})` }} aria-hidden="true" />
          <div className="min-w-0 flex-1 py-1.5">
            <p className="font-semibold text-ink">{actionMsg.failures.length} device{actionMsg.failures.length !== 1 ? 's' : ''} failed</p>
            <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
              {actionMsg.failures.map((f) => (
                <li key={f.id ?? f.name} className="flex min-w-0 flex-wrap gap-x-2">
                  {f.id
                    ? <Link to={`/devices/${f.id}`} className="font-medium text-ink hover:underline">{f.name}</Link>
                    : <span className="font-medium text-ink">{f.name}</span>}
                  <span className="min-w-0 break-words text-ink-2">{f.error}</span>
                </li>
              ))}
            </ul>
          </div>
          <button type="button" onClick={() => setActionMsg(null)} aria-label="Dismiss" className={iconButton}><X className="size-4" /></button>
        </div>
      )}

      <Panel title="Needs attention" aside={
        <span className="text-xs text-ink-3">{thingsToHandle.length} item{thingsToHandle.length !== 1 ? 's' : ''}</span>
      }>
        {/* A fleet with a real backlog can generate dozens of these. Capping the
            list and scrolling keeps the card a fixed part of the page instead of
            something that grows without bound and displaces everything below. */}
        {thingsToHandle.length > 0 ? (
          <ul className="-mx-5 divide-y divide-line-soft overflow-y-auto border-t border-line-soft" style={{ maxHeight: 'min(52vh, 460px)' }}>
            {thingsToHandle.map((item, i) => {
              const { Icon, color, label } = SEVERITY[item.sev];
              return (
                <li key={item.fingerprint ?? i} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-5 py-3">
                  <Icon className="mt-0.5 size-4 shrink-0" style={{ color }} role="img" aria-label={label} />
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="text-[13px] font-medium text-ink [overflow-wrap:anywhere]">{item.title}</p>
                    <p className="mt-0.5 max-w-[75ch] text-xs leading-5 text-ink-2 [overflow-wrap:anywhere]">{item.body}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 max-sm:pl-7">
                    <Link to={item.path} className={`${button} px-3`}>{item.action}</Link>
                    {item.resetOutagesDeviceId != null && canWrite && (
                      <button type="button" className={`${button} px-3`}
                        onClick={() => resetOutages.mutate(item.resetOutagesDeviceId!)}
                        disabled={resetOutages.isPending && resetOutages.variables === item.resetOutagesDeviceId}
                        title="Count outages from now on. Uptime figures and history are kept.">
                        Reset count
                      </button>
                    )}
                    {/* "Not now" rather than "never": an item that is genuinely resolved
                        stops being generated, so a dismissal is time-boxed (#102). */}
                    {item.fingerprint && (
                      <button type="button" className={`${button} px-3`}
                        onClick={() => dismissInsight.mutate({
                          fingerprint: item.fingerprint!, hours: 24,
                          category: item.category, title: item.title,
                        })}
                        // Only the insight being snoozed: one shared flag dimmed
                        // every button in the list at once (#215).
                        disabled={dismissInsight.isPending && dismissInsight.variables?.fingerprint === item.fingerprint}
                        title="Hide this for 24 hours. It returns if it is still true.">
                        Snooze
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <Empty>{insights ? 'Nothing needs attention' : 'Checking…'}</Empty>}
        {(insights?.dismissedCount ?? 0) > 0 && (
          <p className="-mx-5 border-t border-line-soft px-5 pt-3 text-xs text-ink-3" title="They return after 24 hours if still true.">
            {insights!.dismissedCount} snoozed
          </p>
        )}
      </Panel>

      {/* Side by side from 1024 px; stacked below, where side by side left the
          capacity card too narrow for its names (#368). */}
      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Panel title="Capacity & Health" to="/devices" aside={<span className="text-xs text-ink-3">Busiest CPU first</span>}>
          <div ref={capacityRef}>
            {sortedCapacity.length === 0 ? <Empty>No resource data yet</Empty> : (
              <>
                {capacityPrefix && (
                  <p className="pb-2 text-xs text-ink-3">Prefix <span className="mono text-ink-2" title="Left out of the names below">{capacityPrefix}</span></p>
                )}
                <div className="grid items-center gap-x-3 pb-1 text-xs text-ink-3" style={{ gridTemplateColumns: CAPACITY_GRID }}>
                  <span>Device</span>{!capacityNarrow && <span>CPU 24h</span>}<span>CPU now</span><span className="text-right">Mem</span>
                </div>
                <ul ref={capacityListRef} className="-mx-5 overflow-y-auto px-5" style={{ maxHeight: capacityListPx }}>
                  {sortedCapacity.map((c) => {
                    const cpuTitle = `CPU graph${c.cpu_peak_24h != null ? ` · 24h peak ${c.cpu_peak_24h}%` : ''}`;
                    return (
                      // The name opens the device; a metric opens its graph (Ron, #448).
                      <li key={c.id} className="grid min-h-11 items-center gap-x-3" style={{ gridTemplateColumns: CAPACITY_GRID }}>
                        <Link to={`/devices/${c.id}`} title={c.name} className={`group flex min-w-0 flex-col justify-center rounded ${TOUCH}`}>
                          <span className="block truncate text-[13px] font-medium text-ink group-hover:underline">{shortName(c.name, capacityPrefix)}</span>
                          {c.model && <span className="block truncate text-xs text-ink-3">{c.model}</span>}
                        </Link>
                        {!capacityNarrow && (
                          <Link to={`/devices/${c.id}?tab=graphs&graph=cpu`} title={cpuTitle} aria-hidden="true" tabIndex={-1} className="min-w-0">
                            <ResourceTrend points={c.cpu_series} warningAt={75} />
                          </Link>
                        )}
                        <Link to={`/devices/${c.id}?tab=graphs&graph=cpu`} title={cpuTitle} aria-label={`${c.name} CPU ${c.cpu}%`}
                          className={`flex min-h-6 items-center gap-1.5 rounded ${TOUCH}`}>
                          <span className="relative h-2 flex-1 rounded-full bg-surface-3">
                            <span className="block h-full rounded-full" style={{ width: `${Math.min(100, c.cpu)}%`, background: loadColor(c.cpu) }} />
                            {c.cpu_peak_24h != null && c.cpu_peak_24h > c.cpu && (
                              <span className="absolute -top-0.5 h-3 w-0.5 rounded-full bg-ink-3"
                                style={{ left: `min(${Math.min(100, c.cpu_peak_24h)}%, 100% - 2px)` }} />
                            )}
                          </span>
                          <span className="w-8 text-right text-xs font-medium num-tab" style={{ color: loadText(c.cpu) }}>{c.cpu}%</span>
                        </Link>
                        <Link to={`/devices/${c.id}?tab=graphs&graph=memory`} aria-label={`${c.name} memory ${c.mem_pct}%`}
                          className={`inline-flex min-h-6 items-center justify-end rounded text-xs num-tab ${TOUCH}`} style={{ color: memText(c.mem_pct) }}
                          title={[memHint(c), 'Memory graph'].filter(Boolean).join(' · ')}>{c.mem_pct}%</Link>
                      </li>
                    );
                  })}
                </ul>
                {sortedCapacity.length > 5 && <p className="pt-2 text-xs text-ink-3">{sortedCapacity.length} devices</p>}
              </>
            )}
          </div>
        </Panel>

        <Panel title="Security Posture" to="/security" aside={
          <span className="text-xs text-ink-3">{scored.length} scanned</span>
        }>
          {scored.length === 0 ? <Empty>No devices scanned yet</Empty> : (
            <>
              <dl className="mb-3 flex flex-wrap gap-x-8 gap-y-2">
                <div>
                  <dt className="text-xs text-ink-3">Average score</dt>
                  <dd className="text-lg font-semibold leading-7" style={{ color: scoreColor(avgScore) }}>{avgScore}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-3">High severity</dt>
                  <dd className={`text-lg font-semibold leading-7 ${highFindings > 0 ? 'text-bad' : 'text-ink'}`}>{highFindings}</dd>
                </div>
              </dl>
              <ul ref={postureListRef} className="-mx-2 overflow-y-auto" style={{ maxHeight: postureListPx }}>
                {worstDevices.map((d) => (
                  <li key={d.id}>
                    <Link to={`/devices/${d.id}?tab=security`} className={`flex min-h-8 items-center gap-3 rounded-md px-2 text-[13px] hover:bg-surface-2 focus-visible:-outline-offset-2 ${TOUCH}`}>
                      <StatusDot color={scoreColor(d.score)} size={7} />
                      <span className="min-w-0 flex-1 truncate text-ink">{d.name}</span>
                      <span className="num-tab" style={{ color: scoreColor(d.score) }}>{d.score}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
      </div>

      <Panel title="Recent Activity" aside={
        <button type="button" onClick={toggleRequests} aria-pressed={showRequests} title="Include requests made through this app"
          className={`min-h-7 rounded-md px-2 text-xs transition-colors hover:bg-surface-3 ${TOUCH} ${showRequests ? 'bg-surface-3 font-medium text-ink' : 'text-ink-2'}`}>
          App requests{requests > 0 && ` (${requests})`}
        </button>
      }>
        {activity.length === 0 ? <Empty>No recent activity</Empty> : (
          <ul ref={activityListRef} tabIndex={0} aria-label="Recent activity" className="-mx-5 divide-y divide-line-soft overflow-y-auto" style={{ maxHeight: activityListPx }}>
            {activity.map((a, i) => {
              const Icon = a.kind === 'config' ? FileText : a.kind === 'alert' ? Bell : Activity;
              const color = a.kind === 'alert' ? SEVERITY[a.sev === 'error' ? 'error' : 'warn'].color : 'var(--ink-3)';
              return (
                <li key={i} className="flex items-start gap-3 px-5 py-2">
                  <Icon className="mt-0.5 size-4 shrink-0" style={{ color }} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] text-ink [overflow-wrap:anywhere] sm:truncate" title={a.title}>{a.title}</p>
                    <p className="text-xs text-ink-3 [overflow-wrap:anywhere] sm:truncate" title={a.sub}>{a.sub}</p>
                  </div>
                  <time dateTime={a.at} className="shrink-0 text-xs leading-5 text-ink-3">{formatDistanceToNow(new Date(a.at))}</time>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Fleet" to="/devices" aside={
        <span className="text-xs text-ink-3">
          {devices.length} device{devices.length !== 1 ? 's' : ''}
          {fleetOffline > 0 && <span className="font-medium text-bad"> · {fleetOffline} offline</span>}
        </span>
      }>
        {/* One tile per device stops at two rows; past that, the tiles needing
            attention and a link to the rest (#303). */}
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {fleetTiles.map((d) => (
            <li key={d.id} className="min-w-0">
              <Link to={`/devices/${d.id}`} className="block h-full rounded-lg bg-surface-2 px-3 py-2.5 transition-colors hover:bg-surface-3">
                <span className="flex items-center gap-2">
                  <StatusDot color={d.status === 'online' ? 'var(--good)' : d.status === 'offline' ? 'var(--bad)' : 'var(--warn)'} size={7} />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink" title={d.name}>{d.name}</span>
                  {(d.firmware_update_available || d.routerboard_upgrade_available) && (
                    <span title="Update available" className="shrink-0 text-warn"><ArrowUpCircle className="size-4" role="img" aria-label="Update available" /></span>
                  )}
                </span>
                <span className="mt-1.5 flex items-center justify-between gap-2 text-xs text-ink-3">
                  <span className="min-w-0 truncate">
                    {d.status !== 'online' && <span className="font-medium capitalize" style={{ color: d.status === 'offline' ? 'var(--bad)' : 'var(--warn)' }}>{d.status} </span>}
                    <span className="mono">{d.ros_version}</span>
                  </span>
                  <DeviceTypePill type={d.device_type} />
                </span>
              </Link>
            </li>
          ))}
          {fleetHidden > 0 && (
            <li>
              <Link to="/devices" className="flex h-full min-h-11 items-center rounded-lg px-3 text-[13px] font-medium text-accent hover:bg-surface-2 hover:underline">
                View {fleetHidden} more
              </Link>
            </li>
          )}
        </ul>
      </Panel>

      {/* Terminal device picker */}
      {pickTerminal && (
        <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPickTerminal(false)} onKeyDown={(e) => { if (e.key === 'Escape') setPickTerminal(false); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="pick-terminal-title" className="card w-full max-w-sm overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 py-2 pl-5 pr-2">
              <h2 id="pick-terminal-title" className="text-[13px] font-semibold text-ink">Open a terminal on</h2>
              <button type="button" onClick={() => setPickTerminal(false)} aria-label="Close" className={iconButton}><X className="size-4" /></button>
            </div>
            <div className="px-5 pb-3">
              <input
                autoFocus
                value={terminalSearch}
                onChange={(e) => setTerminalSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  const first = filterDevices(devices, terminalSearch).find((d) => d.status === 'online');
                  if (first) { setTerminalDevice({ id: first.id, name: first.name }); setPickTerminal(false); }
                }}
                placeholder="Name, address, site or model"
                aria-label="Search devices"
                className="input w-full max-sm:text-base"
              />
            </div>
            <div className="max-h-[360px] divide-y divide-line-soft overflow-y-auto border-t border-line-soft">
              {[...filterDevices(devices, terminalSearch)].sort((a, b) => (a.status === 'online' ? 0 : 1) - (b.status === 'online' ? 0 : 1)).map((d) => (
                <button key={d.id} type="button" disabled={d.status !== 'online'}
                  onClick={() => { setTerminalDevice({ id: d.id, name: d.name }); setPickTerminal(false); }}
                  className="flex min-h-11 w-full items-center gap-3 px-5 py-2 text-left enabled:hover:bg-surface-2 focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60">
                  <StatusDot color={d.status === 'online' ? 'var(--good)' : 'var(--bad)'} size={7} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink">{d.name}</span>
                    <span className="mono block text-xs text-ink-3">{d.ip_address}</span>
                  </span>
                  {d.status !== 'online' && <span className="text-xs text-ink-3">Offline</span>}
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
