import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, RefreshCw, Layers, Clock, ExternalLink, TerminalSquare, ShieldCheck, Copy, Check, GitBranch, KeySquare, LifeBuoy } from 'lucide-react';
import { hostPort, winboxAddress } from '../utils/deviceAddress';
import { devicesApi, metricsApi } from '../services/api';
import { useCanWrite, useIsAdminIn } from '../hooks/useCanWrite';
import DevicePasswordModal from '../components/devices/DevicePasswordModal';
import { invalidateDevice } from '../utils/invalidateDevice';
import { useSiteStore, scopeSwitch, SCOPE_SWITCH_WINDOW_MS } from '../store/siteStore';
import { useSiteView } from '../hooks/useSiteView';
import TimedChangesList from '../components/TimedChangesList';
import SwitchPortDiagram from '../components/ports/SwitchPortDiagram';
import DeviceTagPicker from '../components/devices/DeviceTagPicker';
import TerminalModal from '../components/TerminalModal';
import DeviceLocationSection from '../components/device-detail/DeviceLocationSection';
import DeviceResourceCards from '../components/device-detail/DeviceResourceCards';
import VlansTab from '../components/device-detail/VlansTab';
import RoutingTab from '../components/device-detail/RoutingTab';
import FirewallTab from '../components/device-detail/FirewallTab';
import FirmwareTab from '../components/device-detail/FirmwareTab';
import SystemConfigTab from '../components/device-detail/SystemConfigTab';
import ConfigHistoryTab from '../components/device-detail/ConfigHistoryTab';
import ExportTab from '../components/device-detail/ExportTab';
import HardwareTab from '../components/device-detail/HardwareTab';
import GraphsTab, { graphFocus, graphTimestamp } from '../components/device-detail/GraphsTab';
import ToolsTab from '../components/device-detail/ToolsTab';
import RadiosTab from '../components/device-detail/RadiosTab';
import AntennaAlignerTab from '../components/device-detail/AntennaAlignerTab';
import { canAlignAntenna } from '../utils/antennaAlignment';
import LteTab from '../components/device-detail/LteTab';
import ConnectionsTab from '../components/device-detail/ConnectionsTab';
import QueuesTab from '../components/device-detail/QueuesTab';
import SecurityTab from '../components/device-detail/SecurityTab';
import clsx from 'clsx';
import { displayState, STATE_LABEL } from '../utils/deviceState';
import DeviceHealthCard from '../components/device-detail/DeviceHealthCard';
import WanFailoverCard from '../components/device-detail/WanFailoverCard';
import BridgesTab from '../components/device-detail/BridgesTab';
import Dot1xTab from '../components/device-detail/Dot1xTab';
import PollingNote from '../components/device-detail/PollingNote';
import { DeviceIdentityBanner } from '../components/security/IdentityChange';
import { isWirelessDevice } from '../utils/wireless';
import SshOnlyBanner from '../components/device-detail/SshOnlyBanner';
import DeviceTopTraffic from '../components/device-detail/DeviceTopTraffic';

type TabKey = 'overview' | 'ports' | 'bridges' | 'dot1x' | 'vlans' | 'routing' | 'firewall' | 'security' | 'queues' | 'connections' | 'config' | 'firmware' | 'config-history' | 'export' | 'hardware' | 'graphs' | 'tools' | 'radios' | 'alignment' | 'lte';

function uptimeParts(raw = '') {
  const parts = [
    { unit: 'week', suffix: 'w', value: Number(raw.match(/(\d+)w/)?.[1]) },
    { unit: 'day', suffix: 'd', value: Number(raw.match(/(\d+)d/)?.[1]) },
    { unit: 'hour', suffix: 'h', value: Number(raw.match(/(\d+)h/)?.[1]) },
    { unit: 'minute', suffix: 'm', value: Number(raw.match(/(\d+)m/)?.[1]) },
  ].filter(({ value }) => value > 0);
  // Show seconds only when the device has been up for less than a minute.
  if (raw && parts.length === 0) {
    parts.push({ unit: 'second', suffix: 's', value: Number(raw.match(/(\d+)s/)?.[1] ?? 0) });
  }
  return parts;
}

export default function DeviceDetailPage() {
  const { formatDateTime } = useDateTimeFormat();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  const [searchParams, setSearchParams] = useSearchParams();
  const VALID_TABS: TabKey[] = ['overview', 'ports', 'bridges', 'dot1x', 'vlans', 'routing', 'firewall', 'security', 'queues', 'connections', 'config', 'firmware', 'config-history', 'export', 'hardware', 'graphs', 'tools', 'radios', 'alignment', 'lte'];
  const requestedTab = searchParams.get('tab') as TabKey | null;
  const activeTab = requestedTab && VALID_TABS.includes(requestedTab) ? requestedTab : 'overview';
  const setActiveTab = (tab: TabKey) => {
    const params = new URLSearchParams(searchParams);
    if (tab === 'overview') params.delete('tab'); else params.set('tab', tab);
    params.delete('graph');
    params.delete('graphAt');
    setSearchParams(params, { replace: true });
  };
  const [autoOpenBridge, setAutoOpenBridge] = useState<string | null>(null);
  const [showTerminal, setShowTerminal] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [addrCopied, setAddrCopied] = useState(false);
  // Why Web Admin couldn't open, or a caveat about where it went (#335).
  const [webNote, setWebNote] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<{ ok: boolean; text: string } | null>(null);

  const deviceId = parseInt(id!);

  const { data: device, isLoading } = useQuery({
    queryKey: ['device', deviceId],
    queryFn: () => devicesApi.get(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
  });

  const { data: resources } = useQuery({
    queryKey: ['device-resources-live', deviceId],
    queryFn: () => devicesApi.getResources(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
    // Read over the API, which an SSH-only device doesn't have yet (#174).
    enabled: device?.status === 'online' && !device?.ssh_only,
  });

  const { data: availability } = useQuery({
    queryKey: ['device-availability', deviceId],
    queryFn: () => metricsApi.deviceAvailability(deviceId, '30d').then((r) => r.data),
    refetchInterval: 60_000,
  });

  // "Use this name": take the router's identity and follow it from now on (#253).
  const adoptIdentity = useMutation({
    meta: { inlineError: true },
    mutationFn: () => devicesApi.update(deviceId, { unlock_name: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['device', deviceId] });
      queryClient.invalidateQueries({ queryKey: ['devices'] });
    },
  });

  // Sync reads everything from the device, then every tab reloads what it shows:
  // it used to refresh only the header and interfaces, so a tab such as VLANs
  // kept its old content after a sync.
  const syncMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () => devicesApi.sync(deviceId),
    onSuccess: () => {
      setSyncNote({ ok: true, text: 'Synced' });
      window.setTimeout(() => setSyncNote((n) => (n?.ok ? null : n)), 5_000);
      void invalidateDevice(queryClient, deviceId);
      // The device list too: the sidebar shows User Manager once Sync finds it.
      void queryClient.invalidateQueries({ queryKey: ['devices'], exact: true });
    },
    onError: (e: unknown) => setSyncNote({ ok: false, text: (e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Sync failed' }),
  });

  // The terminal is for admins in the device's site (#411).
  const canTerminal = useIsAdminIn(device?.site_id);

  // Picking another site or group in the selector while a device outside it
  // is open goes back to the devices list, which shows the new scope (#414).
  // Opening a link to such a device still works; only a switch moves.
  const { currentGroupId } = useSiteStore();
  const { view: siteView } = useSiteView();
  const [switched] = useState(() => Date.now() - scopeSwitch.at < SCOPE_SWITCH_WINDOW_MS);
  const scopeChecked = useRef(false);
  useEffect(() => {
    if (!switched || scopeChecked.current || !device) return;
    // A group's sites come with the site list; wait for them.
    if (currentGroupId != null && !siteView?.length) return;
    scopeChecked.current = true;
    if (siteView && (device.site_id == null || !siteView.includes(device.site_id))) navigate('/devices');
  }, [switched, currentGroupId, siteView, device, navigate]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48">
        <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!device) {
    return (
      <div className="flex flex-col items-center justify-center h-48 gap-3">
        <p className="text-gray-500">Device not found</p>
        <button onClick={() => navigate('/devices')} className="btn-secondary">
          Back to Devices
        </button>
      </div>
    );
  }

  // Web Admin opens where WebFig actually answers: HTTPS when www-ssl is on,
  // each on its configured port (#335). The tab is opened before the lookup so
  // the popup blocker sees a click, and its opener is cut before it navigates.
  async function openWebAdmin() {
    if (!device) return;
    setWebNote(null);
    // An IPv6 literal needs brackets in a URL (addresses can be IPv6 since #170).
    const host = device.ip_address.includes(':') ? `[${device.ip_address}]` : device.ip_address;
    const fallback = `http://${host}/`;
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    const go = (url: string) => {
      if (tab) tab.location.href = url;
      else window.open(url, '_blank', 'noopener,noreferrer');
    };
    try {
      const { data } = await devicesApi.getWebAdmin(deviceId);
      setWebNote(data.note);
      if (data.url) go(data.url);
      else tab?.close();
    } catch {
      // The device didn't answer the API; the old guess is better than nothing.
      go(fallback);
    }
  }

  // Show the Radios tab when the device actually has radios, not when someone
  // tagged it "wireless_ap". A router can carry radios, and a CAPsMAN controller is
  // normally tagged a router — both had no way to reach this tab (#94).
  const isWirelessAP = isWirelessDevice(device);

  const allTabs: { key: TabKey; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'ports', label: 'Ports' },
    { key: 'bridges', label: 'Bridges' },
    { key: 'vlans', label: 'VLANs' },
    // Port authentication (#360): switches and routers, not access points or CPE.
    ...(device.device_type === 'switch' || device.device_type === 'router' ? [{ key: 'dot1x' as TabKey, label: '802.1X' }] : []),
    { key: 'routing', label: 'Routing' },
    { key: 'firewall', label: 'Firewall' },
    { key: 'security', label: 'Security' },
    // RouterOS L3 features are available on every managed device, so show them
    // for all device types (the tabs render a clean empty state when unused).
    { key: 'queues', label: 'Bandwidth' },
    { key: 'connections', label: 'Connections' },
    { key: 'config', label: 'Config' },
    { key: 'firmware', label: 'Firmware' },
    { key: 'config-history', label: 'Config History' },
    { key: 'export', label: 'Export' },
    { key: 'hardware', label: 'Hardware' },
    { key: 'graphs', label: 'Graphs' },
    ...(isWirelessAP ? [{ key: 'radios' as TabKey, label: 'Radios' }] : []),
    ...(canAlignAntenna(device) ? [{ key: 'alignment' as TabKey, label: 'Antenna Aligner' }] : []),
    // Cellular is a property of the hardware, not the device type: a modem turns
    // up on routers, CPE and travel gear alike, so the flag is set from the
    // interface list rather than inferred (discussion #85).
    ...(device.has_lte ? [{ key: 'lte' as TabKey, label: 'LTE' }] : []),
    { key: 'tools', label: 'Tools' },
  ];
  // Added over SSH only (#174): only what works without the API.
  const tabs = allTabs.filter((t) => !device.ssh_only || t.key === 'overview' || t.key === 'config-history' || t.key === 'export');
  // A tab that isn't offered (an SSH-only device, or a link to one) shows the overview.
  const shownTab: TabKey = tabs.some((t) => t.key === activeTab) ? activeTab : 'overview';
  const uptime = uptimeParts(resources?.uptime);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex items-center gap-3 sm:gap-4">
          <button
            onClick={() => navigate('/devices')}
            className="p-2 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors flex-shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-gray-900 dark:text-white">{device.name}</h1>
              <DeviceTagPicker deviceId={deviceId} />
              {(() => {
                const st = displayState(device);
                return (
                  <span
                    className={clsx(
                      'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium flex-shrink-0',
                      st === 'online' && 'status-online',
                      st === 'degraded' && 'status-degraded',
                      st === 'offline' && 'status-offline',
                      (st === 'unknown' || st === 'expected-offline') && 'status-unknown'
                    )}
                  >
                    <span
                      className={clsx(
                        'w-1.5 h-1.5 rounded-full',
                        st === 'online' && 'bg-green-500 animate-pulse',
                        st === 'degraded' && 'bg-amber-500 animate-pulse',
                        st === 'offline' && 'bg-red-500',
                        (st === 'unknown' || st === 'expected-offline') && 'bg-gray-400'
                      )}
                    />
                    {STATE_LABEL[st]}
                  </span>
                );
              })()}
              {device.user_manager && (
                <Link to={`/user-manager?device=${device.id}`} title="This device runs User Manager (RADIUS)"
                  className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300 hover:underline">
                  User Manager
                </Link>
              )}
            </div>
            <p className="text-sm text-gray-500 dark:text-slate-400 font-mono truncate">
              {/* An SSH-only device is reached on its SSH port (#174). */}
              {device.ssh_only ? `${hostPort(device.ip_address, device.ssh_port ?? 22)} (SSH)` : hostPort(device.ip_address, device.api_port)}
              <button type="button" title="Copy the address for Winbox" aria-label="Copy the address for Winbox"
                onClick={() => { void navigator.clipboard.writeText(winboxAddress(device.ip_address)).then(() => { setAddrCopied(true); setTimeout(() => setAddrCopied(false), 1500); }); }}
                className="inline-flex align-middle ml-1.5 p-0.5 rounded text-gray-400 hover:text-blue-600 dark:hover:text-blue-400">
                {addrCopied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
              {device.model && ` · ${device.model}`}
              {device.ros_version && ` · ROS ${device.ros_version}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap sm:ml-auto sm:flex-shrink-0 print:hidden">
          <button
            onClick={() => void openWebAdmin()}
            className="btn-secondary flex items-center gap-2 text-sm"
            title="Open device web interface"
          >
            <ExternalLink className="w-4 h-4" />
            <span className="hidden sm:inline">Web Admin</span>
          </button>
          {webNote && (
            <span className="text-xs text-amber-600 dark:text-amber-400 max-w-xs" role="status">{webNote}</span>
          )}
          {/* This device's part of the map (#305). */}
          <Link
            to={`/topology?device=${device.id}`}
            className="btn-secondary flex items-center gap-2 text-sm"
            title="Show this device and its neighbours on the topology map"
          >
            <GitBranch className="w-4 h-4" />
            <span className="hidden sm:inline">Topology</span>
          </Link>
          {canTerminal && (
            <button
              onClick={() => setShowTerminal(true)}
              className="btn-secondary flex items-center gap-2 text-sm"
              title="Open SSH terminal"
            >
              <TerminalSquare className="w-4 h-4" />
              <span className="hidden sm:inline">Terminal</span>
            </button>
          )}
          {canTerminal && !device.ssh_only && (
            <button
              onClick={() => setShowPassword(true)}
              className="btn-secondary flex items-center gap-2 text-sm"
              title="Change the password of the user MikroTik Manager logs in as, on the device and here"
            >
              <KeySquare className="w-4 h-4" />
              <span className="hidden sm:inline">Password</span>
            </button>
          )}
          {canTerminal && !device.ssh_only && (
            <Link to={`/support-files?device=${device.id}`} className="btn-secondary flex items-center gap-2 text-sm"
              title="Make a support file (supout.rif) on this device and read it here (#483)">
              <LifeBuoy className="w-4 h-4" />
              <span className="hidden sm:inline">Support file</span>
            </Link>
          )}
          {canWrite && (
            <button
              onClick={() => { setSyncNote(null); syncMutation.mutate(); }}
              disabled={syncMutation.isPending}
              className="btn-secondary flex items-center gap-2 text-sm"
              title="Read everything from the device now"
            >
              <RefreshCw className={clsx('w-4 h-4', syncMutation.isPending && 'animate-spin')} />
              <span className="hidden sm:inline">{syncMutation.isPending ? 'Syncing…' : 'Sync'}</span>
            </button>
          )}
          {syncNote && !syncMutation.isPending && (
            <span role="status" className={clsx('text-xs max-w-xs', syncNote.ok ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400')}>
              {syncNote.text}
            </span>
          )}
        </div>
      </div>

      {/* A changed certificate or host key stops the manager connecting (P1-4). */}
      <DeviceIdentityBanner deviceId={deviceId} deviceName={device.name} />
      {device.ssh_only && <SshOnlyBanner device={device} />}

      {/* Tabs */}
      <div className="flex gap-1 border-b border-gray-200 dark:border-slate-700 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={clsx(
              'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px whitespace-nowrap',
              shownTab === tab.key
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                // Printed, only the tab shown is named (#630).
                : 'border-transparent text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-300 print:hidden'
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {shownTab === 'overview' && (
        <div className="space-y-4">
          {/* Resource stats (read over the API; none for an SSH-only device, #174) */}
          {!device.ssh_only && (
          <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <DeviceResourceCards deviceId={deviceId} resources={resources} />

            <div className="card p-4">
              <div className="flex items-center gap-2 mb-2">
                <Clock className="w-4 h-4 text-blue-500" aria-hidden="true" />
                <span className="text-xs font-medium text-gray-500 dark:text-slate-400">Uptime</span>
              </div>
              <div className="text-2xl font-bold text-ink num-tab">
                {uptime.length > 0 ? (
                  <>
                    <span className="sr-only">{uptime.map(({ value, unit }) => `${value} ${unit}${value === 1 ? '' : 's'}`).join(' ')}</span>
                    <span aria-hidden="true" className="flex flex-wrap gap-x-2">
                      {uptime.map(({ value, suffix }) => (
                        <span key={suffix}>{value}<span className="text-sm font-medium text-ink-3">{suffix}</span></span>
                      ))}
                    </span>
                  </>
                ) : '—'}
              </div>
              {/* Time since it last booted, not availability (#326). */}
              {device.boot_at && (
                <dl className="mt-2 border-t border-line-soft pt-2 break-words">
                  <dt className="text-xs text-ink-3">Last boot</dt>
                  <dd className="text-sm font-medium text-ink">
                    <time dateTime={device.boot_at} title="Worked out from the device's uptime counter">
                      {formatDateTime(device.boot_at)}
                    </time>
                  </dd>
                </dl>
              )}
            </div>

            <div className="card p-4">
              <div className="flex items-center gap-2 mb-2">
                <Layers className="w-4 h-4 text-blue-500" aria-hidden="true" />
                <span className="text-xs font-medium text-gray-500 dark:text-slate-400">Version</span>
              </div>
              <dl className="break-words">
                <div>
                  <dt className="text-xs text-ink-3">RouterOS</dt>
                  <dd className="text-2xl font-bold text-ink num-tab">{device.ros_version || '—'}</dd>
                </div>
                <div className="mt-2 border-t border-line-soft pt-2">
                  <dt className="text-xs text-ink-3">RouterBOOT</dt>
                  <dd className="text-sm font-semibold text-ink num-tab">{device.firmware_version || '—'}</dd>
                </div>
              </dl>
            </div>
          </div>
          )}

          {/* What's driving the traffic (#524), from NetFlow; hidden without any. */}
          <DeviceTopTraffic deviceId={device.id} />

          {/* Availability card */}
          <div className="card p-4">
            <div className="flex items-center gap-2 mb-3">
              <ShieldCheck className="w-4 h-4 text-blue-500" />
              <span className="text-sm font-semibold text-gray-900 dark:text-white">30-Day Availability</span>
            </div>
            {availability ? (
              <div className="flex flex-wrap gap-6">
                <div>
                  <div className={clsx(
                    'text-3xl font-bold',
                    availability.uptimePct >= 99 ? 'text-green-500' : availability.uptimePct >= 95 ? 'text-yellow-500' : 'text-red-500'
                  )}>
                    {availability.uptimePct.toFixed(2)}%
                  </div>
                  <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5" title="Share of the last 30 days the manager could reach this device">Availability</div>
                </div>
                <div>
                  <div className="text-2xl font-bold text-gray-900 dark:text-white">{availability.totalOutages}</div>
                  <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Outages</div>
                </div>
                {/* Reboots, seen from the uptime counter: one quicker than a poll never shows as an outage (#326). */}
                <div title={device.last_reboot_at ? `Last: ${formatDateTime(device.last_reboot_at)}` : 'Counted from the device’s uptime, including reboots too quick to show as outages'}>
                  <div className="text-2xl font-bold text-gray-900 dark:text-white">{device.reboots_30d ?? 0}</div>
                  <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Reboots</div>
                </div>
                {availability.longestOutageSec > 0 && (
                  <div>
                    <div className="text-2xl font-bold text-gray-900 dark:text-white">
                      {availability.longestOutageSec < 60
                        ? `${availability.longestOutageSec}s`
                        : availability.longestOutageSec < 3600
                        ? `${Math.round(availability.longestOutageSec / 60)}m`
                        : `${(availability.longestOutageSec / 3600).toFixed(1)}h`}
                    </div>
                    <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Longest outage</div>
                  </div>
                )}
                <div className="flex-1 min-w-[120px] self-center">
                  <div className="h-2 bg-gray-200 dark:bg-slate-600 rounded-full overflow-hidden">
                    <div
                      className={clsx(
                        'h-full rounded-full transition-all',
                        availability.uptimePct >= 99 ? 'bg-green-500' : availability.uptimePct >= 95 ? 'bg-yellow-500' : 'bg-red-500'
                      )}
                      style={{ width: `${availability.uptimePct}%` }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-sm text-gray-400 dark:text-slate-500">No availability data yet</div>
            )}
          </div>

          {/* System details */}
          <div className="card p-5">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-4">
              System Information
            </h3>
            <div className="info-grid grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="flex justify-between py-1 border-b border-gray-100 dark:border-slate-700">
                <span className="text-gray-500 dark:text-slate-400" title="The name shown in the manager">Name</span>
                <span className="font-medium text-gray-900 dark:text-white text-right">{device.name}</span>
              </div>
              {/* The router's own name, when it differs from the manager's (#253). */}
              {device.ros_identity && device.ros_identity.trim() !== device.name.trim() && (
                <div className="flex justify-between items-center gap-2 py-1 border-b border-gray-100 dark:border-slate-700">
                  <span className="text-gray-500 dark:text-slate-400" title="The name set on the router itself (/system identity)">Identity on the router</span>
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-gray-900 dark:text-white truncate">{device.ros_identity}</span>
                    {canWrite && (
                      <button type="button" disabled={adoptIdentity.isPending} onClick={() => adoptIdentity.mutate()}
                        title="Show the router's own name here, and follow it if it changes"
                        className="text-xs text-blue-600 dark:text-blue-400 hover:underline flex-shrink-0 disabled:opacity-50">
                        {adoptIdentity.isPending ? 'Switching…' : 'Use this name'}
                      </button>
                    )}
                  </span>
                </div>
              )}
              {([
                ['IP Address', device.ip_address],
                ['Model', device.model || '—'],
                ['Serial Number', device.serial_number || '—'],
                ['RouterOS Version', device.ros_version || '—'],
                ['Firmware', device.firmware_version || '—'],
                ['Type', device.device_type === 'wisp' ? 'WS' : device.device_type],
                ['API Port', device.ssh_only ? 'Not enabled yet' : String(device.api_port)],
                ['Added', new Date(device.created_at).toLocaleDateString()],
                ['Last Seen', device.last_seen ? formatDateTime(new Date(device.last_seen), { month: 'numeric', second: '2-digit' }) : '—'],
              ] as [string, string][]).map(([k, v]) => (
                <div key={k} className="flex justify-between py-1 border-b border-gray-100 dark:border-slate-700">
                  <span className="text-gray-500 dark:text-slate-400">{k}</span>
                  <span className="font-medium text-gray-900 dark:text-white text-right">{v}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Hardware health and intermittent setting (#168) */}
          <DeviceHealthCard device={device} />

          {/* Which uplink is in use, where WAN failover is set up (#654) */}
          <WanFailoverCard deviceId={deviceId} onOpen={() => {
            const params = new URLSearchParams(searchParams);
            params.set('tab', 'routing');
            params.set('sub', 'wan-failover');
            setSearchParams(params, { replace: true });
          }} />

          {/* Physical location, rack & notes */}
          <DeviceLocationSection device={device} />

          {/* Polling and backup settings in force, and where each comes from (#261) */}
          <PollingNote deviceId={deviceId} siteId={device.site_id ?? null} />
        </div>
      )}

      {shownTab === 'ports' && (
        <>
          <SwitchPortDiagram
            key={deviceId}
            deviceId={deviceId}
            deviceName={device?.name}
            deviceModel={device?.model}
            autoOpenBridge={autoOpenBridge ?? undefined}
            onBridgeOpened={() => setAutoOpenBridge(null)}
          />
          {/* Port changes this switch will put back (#580); nothing when there are none. */}
          <TimedChangesList deviceId={deviceId} openOnly asCard />
        </>
      )}
      {shownTab === 'vlans' && (
        <VlansTab
          deviceId={deviceId}
          deviceName={device?.name}
          deviceType={device?.device_type}
          onGoToPorts={(bridgeName) => { setAutoOpenBridge(bridgeName); setActiveTab('ports'); }}
        />
      )}
      {shownTab === 'bridges' && (
        <BridgesTab deviceId={deviceId} deviceName={device.name}
          onGoToPorts={(bridgeName) => { if (bridgeName) setAutoOpenBridge(bridgeName); setActiveTab('ports'); }} />
      )}
      {shownTab === 'dot1x' && <Dot1xTab deviceId={deviceId} deviceName={device.name} canWrite={canWrite} />}
      {shownTab === 'routing' && <RoutingTab deviceId={deviceId} deviceName={device.name} initialSubTab={searchParams.get('sub') === 'wan-failover' ? 'WAN Failover' : undefined} />}
      {shownTab === 'firewall' && <FirewallTab deviceId={deviceId} deviceName={device.name} />}
      {shownTab === 'security' && <SecurityTab deviceId={deviceId} deviceName={device.name} onQuickRules={(family) => {
        const p = new URLSearchParams(searchParams);
        p.set('tab', 'firewall');
        p.set('quick', 'input-basics');
        if (family === 'ipv6') p.set('family', 'ipv6'); else p.delete('family');
        setSearchParams(p, { replace: true });
      }} />}
      {shownTab === 'queues' && <QueuesTab deviceId={deviceId} />}
      {shownTab === 'connections' && <ConnectionsTab deviceId={deviceId} />}
      {shownTab === 'config' && <SystemConfigTab deviceId={deviceId} device={device} />}
      {shownTab === 'firmware' && <FirmwareTab deviceId={deviceId} device={device} />}
      {shownTab === 'config-history' && <ConfigHistoryTab deviceId={deviceId} />}
      {shownTab === 'export' && <ExportTab deviceId={deviceId} deviceName={device.name} />}
      {shownTab === 'hardware' && <HardwareTab deviceId={deviceId} />}
      {shownTab === 'graphs' && (
        <GraphsTab key={deviceId} deviceId={deviceId} focus={graphFocus(searchParams.get('graph'))}
          at={graphTimestamp(searchParams.get('graphAt'))}
          onClearTime={() => {
            const params = new URLSearchParams(searchParams);
            params.delete('graphAt');
            setSearchParams(params, { replace: true });
          }} />
      )}
      {shownTab === 'radios' && <RadiosTab deviceId={deviceId} deviceStatus={device.status} />}
      {shownTab === 'alignment' && <AntennaAlignerTab key={deviceId} device={device} />}
      {shownTab === 'lte' && <LteTab deviceId={deviceId} />}
      {shownTab === 'tools' && <ToolsTab deviceId={deviceId} />}

      {showPassword && <DevicePasswordModal devices={[device]} onClose={() => setShowPassword(false)} />}
      {showTerminal && (
        <TerminalModal
          deviceId={deviceId}
          deviceName={device.name}
          onClose={() => setShowTerminal(false)}
        />
      )}
    </div>
  );
}
