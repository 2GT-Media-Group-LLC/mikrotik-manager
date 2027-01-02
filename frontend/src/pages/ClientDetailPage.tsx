import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import DestinationsList from '../components/traffic/DestinationsList';
import DnsNamesList from '../components/traffic/DnsNamesList';
import { Fragment, useState } from 'react';
import { useRememberedRange } from '../hooks/useRememberedRange';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Wifi, Network, Router, Layers, Activity,
  Power, Save, Clock, ChevronRight, AlertCircle, Pencil, X, Gauge, Check, WifiOff, Box, Pin,
  KeyRound, Cloud, Shield,
  Ban,
} from 'lucide-react';
import { isVpnKey, vpnServiceLabel, sessionClientKind } from '../utils/vpnClient';
import { useCanWrite } from '../hooks/useCanWrite';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
  BarChart, Bar, Cell, ReferenceLine,
} from 'recharts';
import { format, formatDistanceToNow, parseISO } from 'date-fns';
import RoamingCard from '../components/clients/RoamingCard';
import { clientsApi, trafficApi, devicesApi, networkServicesApi } from '../services/api';
import DevicePicker from '../components/common/DevicePicker';
import { apiErrorMessage } from '../utils/apiError';
import type { Device } from '../types';
import { limitDeviceFor } from '../utils/clientLimit';
import { radioBand } from '../utils/channelPlan';
import FastTrackNote from '../components/common/FastTrackNote';
import { CATEGORY_META, SELECTABLE_CATEGORIES } from '../utils/clientCategories';
import type { ClientDetail } from '../services/api';
import type { SignalPoint } from '../services/api';
import clsx from 'clsx';
import { roleLabel } from '../utils/snmpDevices';
import { formatRatePair } from '../utils/wifiRate';
import ClientAddressLists from '../components/clients/ClientAddressLists';
import ClientLeaseStatus from '../components/clients/ClientLeaseStatus';
import ClientMonitorCard from '../components/monitoring/ClientMonitorCard';
import ClientBlockCard from '../components/clients/ClientBlockCard';
import { useClientBlock } from '../hooks/useClientBlock';
import { unreadableText } from '../utils/roamText';
import { disconnectClient } from '../utils/disconnectClient';
import { chartTooltip, inDeclaredOrder, pieTooltip } from '../components/common/chartTooltip';
import { useThemeStore } from '../store/themeStore';
import { trafficFormat } from '../utils/trafficUnits';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function signalColor(dbm: number | null): string {
  if (dbm === null) return 'text-gray-400 dark:text-slate-500';
  if (dbm >= -55) return 'text-green-600 dark:text-green-400';
  if (dbm >= -65) return 'text-lime-600 dark:text-lime-400';
  if (dbm >= -75) return 'text-yellow-600 dark:text-yellow-400';
  return 'text-red-500 dark:text-red-400';
}

function signalLabel(dbm: number | null): string {
  if (dbm === null) return '—';
  if (dbm >= -55) return 'Excellent';
  if (dbm >= -65) return 'Good';
  if (dbm >= -75) return 'Fair';
  return 'Poor';
}

function deviceIcon(type?: string) {
  if (type === 'wireless_ap') return Wifi;
  if (type === 'switch') return Layers;
  return Router;
}

// ─── Connectivity Timeline ────────────────────────────────────────────────────

function ConnectivityTimeline({ mac }: { mac: string }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [range, setRange] = useRememberedRange<'2h' | '24h' | '7d'>('client-connectivity', '24h', ['2h', '24h', '7d']);

  const { data: points = [], isLoading } = useQuery({
    queryKey: ['client-presence', mac, range],
    queryFn: () => clientsApi.getPresence(mac, range).then(r => r.data),
    refetchInterval: 60_000,
  });

  const ranges = [
    { value: '2h', label: '2h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
  ] as const;

  const onlineCount = points.filter(p => p.online > 0).length;
  const uptimePct = points.length > 0 ? Math.round((onlineCount / points.length) * 100) : null;

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-gray-400" />
          <h2 className="text-sm font-semibold text-gray-800 dark:text-white">Connectivity</h2>
          {uptimePct !== null && (
            <span className={clsx(
              'text-xs font-medium px-1.5 py-0.5 rounded',
              uptimePct >= 90
                ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
                : uptimePct >= 70
                ? 'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-400'
                : 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400'
            )}>
              {uptimePct}% uptime
            </span>
          )}
        </div>
        <div className="flex gap-1">
          {ranges.map(r => (
            <button
              key={r.value}
              onClick={() => setRange(r.value)}
              className={clsx(
                'px-2 py-1 text-xs rounded font-medium transition-colors',
                range === r.value
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700'
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="h-8 bg-gray-100 dark:bg-slate-700 rounded animate-pulse" />
      ) : points.length === 0 ? (
        <div className="h-8 flex items-center justify-center text-xs text-gray-400 dark:text-slate-500 bg-gray-50 dark:bg-slate-800 rounded">
          No presence data yet — data accumulates as the client is polled
        </div>
      ) : (
        <div className="space-y-1">
          <div className="flex h-8 rounded overflow-hidden gap-px">
            {points.map((p, i) => (
              <div
                key={i}
                title={`${formatDateTime(parseISO(p.time), { year: undefined })} — ${p.online ? 'Online' : 'Offline'}`}
                className={clsx(
                  'flex-1 transition-colors',
                  p.online ? 'bg-green-500 dark:bg-green-600' : 'bg-gray-200 dark:bg-slate-700'
                )}
              />
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-gray-400 dark:text-slate-500">
            <span>{points.length > 0 ? range === '7d' ? format(parseISO(points[0].time), 'MMM d') : formatTime(parseISO(points[0].time)) : ''}</span>
            <span>now</span>
          </div>
          <div className="flex items-center gap-3 text-[10px] text-gray-500 dark:text-slate-400">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm bg-green-500 inline-block" />
              Online
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm bg-gray-200 dark:bg-slate-700 inline-block" />
              Offline
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Connection Diagram ───────────────────────────────────────────────────────

/**
 * A node's name, wrapped rather than cut off (#363: "01-NIKITINA-ASW01-2F"
 * showed as "01-NIKITINA-A…" with no way to read the rest), with the full
 * name on hover and a link to the device where there is one.
 */
function NodeLabel({ text, to }: { text: string; to?: string }) {
  const cls = 'text-[11px] text-center font-medium max-w-[160px] break-words';
  return to ? (
    <Link to={to} title={text} className={clsx(cls, 'text-blue-600 dark:text-blue-400 hover:underline')}>{text}</Link>
  ) : (
    <span title={text} className={clsx(cls, 'text-gray-700 dark:text-slate-300')}>{text}</span>
  );
}

/** One box on the path: an icon, the name (linked when managed), and what's under it. */
function PathNode({ icon: Icon, tone, name, to, lines }: {
  icon: typeof Router; tone: 'client' | 'device' | 'up' | 'unmanaged' | 'offline' | 'internet';
  name: string; to?: string; lines: { text: string; mono?: boolean; accent?: boolean; bad?: boolean }[];
}) {
  const [box, ink] = (() => {
    switch (tone) {
      case 'client': return ['bg-green-100 dark:bg-green-900/30', 'text-green-600 dark:text-green-400'];
      case 'device': return ['bg-blue-100 dark:bg-blue-900/30', 'text-blue-600 dark:text-blue-400'];
      case 'up': return ['bg-purple-100 dark:bg-purple-900/30', 'text-purple-600 dark:text-purple-400'];
      case 'unmanaged': return ['bg-gray-100 dark:bg-slate-700', 'text-gray-500 dark:text-slate-400'];
      case 'internet': return ['bg-sky-100 dark:bg-sky-900/30', 'text-sky-600 dark:text-sky-400'];
      default: return ['bg-gray-100 dark:bg-slate-700', 'text-gray-400'];
    }
  })();
  return (
    <div className="flex flex-col items-center gap-1 min-w-[80px]">
      <div className={clsx('w-10 h-10 rounded-xl flex items-center justify-center', box)}>
        <Icon className={clsx('w-5 h-5', ink)} />
      </div>
      <NodeLabel text={name} to={to} />
      {lines.map((l) => (
        <span key={l.text} className={clsx('text-[10px]', l.mono && 'font-mono',
          l.bad ? 'text-red-500 font-medium' : l.accent ? 'text-blue-500 dark:text-blue-400 font-medium' : 'text-gray-400 dark:text-slate-500')}>{l.text}</span>
      ))}
    </div>
  );
}

/** The arrow between two steps, with the port it leaves by. */
function PathArrow({ port, title }: { port?: string | null; title?: string }) {
  return (
    <div className="flex flex-col items-center flex-shrink-0 -mt-4" title={title}>
      {port ? <span className="text-[9px] font-mono text-gray-400 dark:text-slate-500">{port}</span> : <span className="h-3" />}
      <ChevronRight className="w-4 h-4 text-gray-300 dark:text-slate-600" />
    </div>
  );
}

/**
 * The client, the device it's on, and that device's way to the top of the
 * site, a step at a time: by spanning tree where it says, otherwise by
 * neighbour discovery. A managed device's own address starts at the device.
 */
function ConnectionDiagram({ client }: { client: ClientDetail }) {
  const ClientIcon = client.client_type === 'wireless' ? Wifi : client.client_type === 'vpn' ? KeyRound : Network;
  const clientName = client.custom_name || client.hostname || client.mac_address;
  const own = client.own_device ?? null;
  // Older servers sent only the first step.
  const path = client.path ?? (client.upstream_device_name ? [{
    device_id: client.upstream_device_id ?? null, name: client.upstream_device_name, device_type: client.upstream_device_type ?? null,
    ip: client.upstream_device_ip ?? null, managed: client.upstream_managed !== false, from_port: null,
    port: client.upstream_interface ?? null, how: 'discovery' as const,
  }] : []);

  return (
    <div className="card p-4 space-y-3">
      <h2 className="text-sm font-semibold text-gray-800 dark:text-white flex items-center gap-2">
        <Activity className="w-4 h-4 text-gray-400" />
        {client.active ? 'Connection Path' : 'Last Connection Path'}
      </h2>
      {!client.active && !own && (
        <p className="text-xs text-gray-500 dark:text-slate-400">
          Offline now. This is where it was{client.last_seen ? ` when it was last seen, ${formatDistanceToNow(new Date(client.last_seen), { addSuffix: true })}` : ' last seen'}.
        </p>
      )}
      {own && (
        <p className="text-xs text-gray-500 dark:text-slate-400">
          This is an address of <Link to={`/devices/${own.id}`} className="text-blue-600 dark:text-blue-400 hover:underline">{own.name}</Link> itself,
          heard by the switches around it, so the path starts at that device.
        </p>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        {own ? (
          <PathNode icon={deviceIcon(own.device_type ?? undefined)} tone="device" name={own.name} to={`/devices/${own.id}`}
            lines={own.ip_address ? [{ text: own.ip_address, mono: true }] : []} />
        ) : (<>
          <PathNode icon={ClientIcon} tone={client.active ? 'client' : 'offline'} name={clientName}
            lines={client.ip_address ? [{ text: client.ip_address, mono: true }] : []} />
          <PathArrow />
          <PathNode icon={deviceIcon(client.device_type)} tone="device" name={client.device_name || 'Unknown'}
            to={client.device_id ? `/devices/${client.device_id}` : undefined}
            lines={client.ssid ? [{ text: client.ssid, accent: true }] : client.interface_name ? [{ text: client.interface_name, mono: true }] : []} />
        </>)}

        {path.map((h, i) => (
          <Fragment key={`${h.device_id ?? h.name}-${i}`}>
            <PathArrow port={h.from_port}
              title={h.kind === 'internet' ? 'The gateway’s WAN'
                : h.kind === 'gateway' ? 'Neighbour discovery shows the site’s SNMP gateway here'
                  : h.how === 'stp' ? 'Spanning tree names this as the way up' : 'Chosen from neighbour discovery: no spanning-tree answer here'} />
            {h.kind === 'internet' ? (
              <PathNode icon={Cloud} tone="internet" name="Internet"
                lines={(h.wan ?? []).flatMap((w) => [
                  ...(w.isp?.org ? [{ text: w.isp.asn ? `${w.isp.org} (AS${w.isp.asn})` : w.isp.org, accent: true }] : []),
                  ...(w.address ? [{ text: w.address, mono: true }] : []),
                  ...(w.up === false ? [{ text: `${w.iface ?? 'WAN'} down`, bad: true }] : []),
                ])} />
            ) : h.kind === 'gateway' ? (
              <PathNode icon={Shield} tone="up" name={h.name} to={h.ip ? `/snmp-devices/${encodeURIComponent(h.ip)}` : '/devices?type=GW'}
                lines={[
                  ...(h.port ? [{ text: h.port, mono: true }] : []),
                  { text: 'SNMP gateway' },
                  ...(h.ip ? [{ text: h.ip, mono: true }] : []),
                  ...(h.ok === false ? [{ text: 'last read failed', bad: true }] : []),
                ]} />
            ) : h.kind === 'snmp' || h.kind === 'unifi' ? (
              <PathNode icon={h.role === 'gateway' ? Shield : deviceIcon(h.role === 'ap' ? 'wireless_ap' : h.role)} tone="up" name={h.name}
                to={h.ref ? `/${h.kind}-devices/${h.ref}` : undefined}
                lines={[
                  ...(h.port ? [{ text: h.port, mono: true }] : []),
                  { text: `${h.kind === 'unifi' ? 'UniFi' : 'SNMP'} ${h.role === 'other' || !h.role ? 'device' : roleLabel(h.role).toLowerCase()}` },
                  ...(h.ip ? [{ text: h.ip, mono: true }] : []),
                  ...(h.ok === false ? [{ text: h.kind === 'unifi' ? 'offline' : 'last read failed', bad: true }] : []),
                ]} />
            ) : <PathNode icon={!h.managed || h.other_site ? Box : deviceIcon(h.device_type ?? undefined)}
              tone={h.managed && !h.other_site ? 'up' : 'unmanaged'}
              name={h.name} to={h.device_id ? `/devices/${h.device_id}` : undefined}
              lines={[
                ...(h.port ? [{ text: h.port, mono: true }] : []),
                ...(h.other_site ? [{ text: 'in a site you can’t see' }] : !h.managed ? [{ text: 'not managed' }] : []),
                ...(h.ip && !h.managed ? [{ text: h.ip, mono: true }] : []),
              ]} />}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

// ─── Client Details Card ──────────────────────────────────────────────────────

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 border-b border-gray-100 dark:border-slate-700/50 last:border-0">
      <span className="text-xs text-gray-500 dark:text-slate-400 shrink-0 pt-0.5">{label}</span>
      <div className="text-xs text-gray-800 dark:text-slate-200 text-right">{children}</div>
    </div>
  );
}

// Quick per-client bandwidth cap: a RouterOS simple queue for the client's
// address on the router it goes through. Mirrors the Queues tab but one-click.
function LimitBandwidth({ client, ip, name, onClose }: { client: ClientDetail; ip: string; name: string; onClose: () => void }) {
  const [up, setUp] = useState('10M');
  const [down, setDown] = useState('50M');
  const [status, setStatus] = useState<'idle' | 'saving' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const qc = useQueryClient();

  const { data: allDevices = [] } = useQuery({
    queryKey: ['devices'], queryFn: () => devicesApi.list().then((r) => r.data), staleTime: 60_000,
  });
  const devices = allDevices as Device[];
  const site = devices.find((d) => d.id === client.device_id)?.site_id ?? null;
  // Routers first; the client's own site's devices only.
  const choices = devices.filter((d) => d.site_id === site && d.status === 'online')
    .sort((a, b) => Number(b.device_type === 'router') - Number(a.device_type === 'router') || a.name.localeCompare(b.name));
  const deviceId = picked ?? limitDeviceFor(client, devices) ?? client.device_id;
  const device = devices.find((d) => d.id === deviceId);
  const onRouter = device?.device_type === 'router';

  // A dynamic lease moves: the queue keeps the address, not the client.
  const { data: leases } = useQuery({
    queryKey: ['ns-leases', deviceId, 'ipv4'],
    queryFn: () => networkServicesApi.getLeases(deviceId, 'ipv4').then((r) => r.data),
    enabled: onRouter,
    staleTime: 30_000,
  });
  const lease = leases?.find((l) => l['address'] === ip || l['active-address'] === ip);
  const dynamicLease = lease && lease['dynamic'] === 'true' ? lease : null;
  const makeStatic = useMutation({
    mutationFn: () => networkServicesApi.makeLeaseStatic(deviceId, dynamicLease!['.id'], 'ipv4'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ns-leases', deviceId, 'ipv4'] }),
  });

  const apply = async () => {
    setStatus('saving'); setError('');
    try {
      await devicesApi.addQueue(deviceId, {
        name: `mm-${name}-${ip}`.slice(0, 60).replace(/[^a-zA-Z0-9._-]/g, '_'),
        target: ip,
        max_limit: `${up || '0'}/${down || '0'}`,
        comment: `Limit for ${name} (MikroMan)`,
      });
      setStatus('done'); setTimeout(onClose, 2500);
    } catch (e) {
      setStatus('error');
      setError((e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to create queue');
    }
  };

  return (
    <div className="space-y-2 border border-emerald-200 dark:border-emerald-800 rounded-lg p-2.5">
      <label className="block text-[10px] text-gray-500 dark:text-slate-400">On
        <DevicePicker className="mt-0.5 py-1 text-xs" devices={choices} value={deviceId} aria-label="Device for the limit"
          describe={(d) => (d.device_type === 'router' ? null : d.device_type ?? null)}
          onChange={(id) => { if (id != null) setPicked(id); }} />
      </label>
      {device && !onRouter && (
        <p className="text-[10px] text-amber-700 dark:text-amber-400">
          This is {device.device_type === 'wireless_ap' ? 'an access point' : device.device_type === 'switch' ? 'a switch' : 'not a router'}.
          Traffic it bridges, or switches in hardware, never reaches its queues, so a limit here usually does nothing.
          Put it on the router the client goes through.
        </p>
      )}
      {dynamicLease && (
        <p className="text-[10px] text-amber-700 dark:text-amber-400">
          <span className="font-mono">{ip}</span> is a dynamic DHCP lease. If the client gets a different address, the limit
          stays on this one.{' '}
          <button type="button" onClick={() => makeStatic.mutate()} disabled={makeStatic.isPending}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-amber-300 dark:border-amber-700 font-medium hover:bg-amber-100 dark:hover:bg-amber-900/40 disabled:opacity-50">
            <Pin className="w-3 h-3" />{makeStatic.isPending ? 'Making static…' : 'Make static'}
          </button>
          {makeStatic.isError && <span className="ml-1 text-red-500">{apiErrorMessage(makeStatic.error)}</span>}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[10px] text-gray-500 dark:text-slate-400">Upload
          <input className="input font-mono mt-0.5 py-1 text-xs" value={up} onChange={e => setUp(e.target.value)} placeholder="10M" /></label>
        <label className="text-[10px] text-gray-500 dark:text-slate-400">Download
          <input className="input font-mono mt-0.5 py-1 text-xs" value={down} onChange={e => setDown(e.target.value)} placeholder="50M" /></label>
      </div>
      <FastTrackNote deviceId={deviceId} compact />
      {error && <p className="text-[10px] text-red-500">{error}</p>}
      <div className="flex items-center gap-2">
        <button onClick={apply} disabled={status === 'saving'}
          className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">
          {status === 'done' ? <><Check className="w-3 h-3" /> Applied</> : status === 'saving' ? 'Applying…' : 'Apply limit'}
        </button>
        <button onClick={onClose} className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-slate-300">Cancel</button>
      </div>
      <p className="text-[10px] text-gray-400 dark:text-slate-500">
        Creates a simple queue on {device?.name ?? 'the device'} for <span className="font-mono">{ip}</span>. Manage it later under
        that device&apos;s Bandwidth tab.
      </p>
    </div>
  );
}

/** One of the card's actions, all in one row. `open`: its form shows below. */
function ActionButton({ icon: Icon, tone, open, children, ...button }: {
  icon: typeof Power; tone: string; open?: boolean; children: React.ReactNode;
} & Pick<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'disabled' | 'title'>) {
  return (
    <button type="button" aria-expanded={open} {...button}
      className={clsx('flex-1 min-w-fit inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors',
        'text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed',
        open ? 'border-blue-500 bg-gray-100 dark:bg-slate-700' : 'border-gray-200 dark:border-slate-600')}>
      <Icon className={clsx('w-3.5 h-3.5', tone)} aria-hidden />{children}
    </button>
  );
}

/** One line for no notes, more as they get longer. */
const noteRows = (notes: string) =>
  Math.min(6, notes.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 80)), 0));

function ClientDetailsCard({ client, canWrite }: { client: ClientDetail; canWrite: boolean }) {
  const [listsOpen, setListsOpen] = useState(false);
  const qc = useQueryClient();
  const [notes, setNotes] = useState(client.comment || '');
  const [notesChanged, setNotesChanged] = useState(false);
  const [wolStatus, setWolStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [kick, setKick] = useState<{ busy: boolean; ok?: boolean; message?: string }>({ busy: false });
  const [panel, setPanel] = useState<'block' | 'limit' | null>(null);
  const isVpn = client.client_type === 'vpn';
  const name = client.custom_name || client.hostname || client.mac_address;
  const { data: blockInfo } = useClientBlock(client.mac_address, canWrite && !isVpn);
  const [editingName, setEditingName] = useState(false);
  const [nameValue, setNameValue] = useState(client.custom_name || '');

  const nameMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () => clientsApi.updateHostname(client.mac_address, nameValue),
    onSuccess: () => {
      // Invalidate everywhere names are shown
      qc.invalidateQueries({ queryKey: ['client-detail', client.mac_address] });
      qc.invalidateQueries({ queryKey: ['clients'] });
      qc.invalidateQueries({ queryKey: ['wireless-clients-page'] });
      setEditingName(false);
    },
  });

  const notesMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () => clientsApi.updateNotes(client.mac_address, notes),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['client-detail', client.mac_address] });
      setNotesChanged(false);
    },
  });

  const categoryMutation = useMutation({
    mutationFn: (category: string | null) => clientsApi.updateCategory(client.mac_address, category),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['client-detail', client.mac_address] });
      qc.invalidateQueries({ queryKey: ['clients'] });
      qc.invalidateQueries({ queryKey: ['wireless-clients-page'] });
    },
  });

  // Disconnect from the access point (#338).
  const handleDisconnect = async () => {
    setKick({ busy: true });
    const r = await disconnectClient(client.mac_address, client.custom_name || client.hostname || client.mac_address, client.device_name);
    setKick(r ? { busy: false, ok: r.ok, message: r.message } : { busy: false });
    if (r?.ok) {
      qc.invalidateQueries({ queryKey: ['client-detail', client.mac_address] });
      qc.invalidateQueries({ queryKey: ['clients'] });
    }
  };

  const handleWol = async () => {
    setWolStatus('sending');
    try {
      await clientsApi.wol(client.mac_address);
      setWolStatus('sent');
      setTimeout(() => setWolStatus('idle'), 3000);
    } catch {
      setWolStatus('error');
      setTimeout(() => setWolStatus('idle'), 3000);
    }
  };

  return (
    <div className="card p-4 flex flex-col gap-3">
      <h2 className="text-sm font-semibold text-gray-800 dark:text-white">Client Details</h2>

      <div className="space-y-0">
        {/* Editable name row */}
        <div className="flex items-start justify-between gap-4 py-1.5 border-b border-gray-100 dark:border-slate-700/50">
          <span className="text-xs text-gray-500 dark:text-slate-400 shrink-0 pt-0.5">Name</span>
          <div className="flex-1 flex items-center justify-end gap-1 min-w-0">
            {editingName ? (
              <>
                <input
                  autoFocus
                  type="text"
                  className="flex-1 min-w-0 rounded border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs text-gray-800 dark:text-slate-200 px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder={client.hostname || 'e.g. Office Printer'}
                  value={nameValue}
                  onChange={e => setNameValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') nameMutation.mutate(); if (e.key === 'Escape') setEditingName(false); }}
                />
                <button
                  onClick={() => nameMutation.mutate()}
                  disabled={nameMutation.isPending}
                  className="p-1 rounded text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30"
                  title="Save"
                >
                  <Save className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => { setEditingName(false); setNameValue(client.custom_name || ''); }}
                  className="p-1 rounded text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700"
                  title="Cancel"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            ) : (
              <>
                <span className="text-xs text-gray-800 dark:text-slate-200 truncate">
                  {client.custom_name || client.hostname || (
                    <span className="italic text-gray-400 dark:text-slate-500">No name</span>
                  )}
                  {client.custom_name && (
                    <span className="ml-1.5 text-[10px] text-blue-500">custom</span>
                  )}
                </span>
                {canWrite && (
                  <button
                    onClick={() => setEditingName(true)}
                    className="p-1 rounded text-gray-300 dark:text-slate-600 hover:text-gray-500 dark:hover:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700 flex-shrink-0"
                    title="Edit name"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {nameMutation.isError && (
          <p className="text-[11px] text-red-500 pb-1">Failed to save name.</p>
        )}

        <DetailRow label="Status">
          <span className={clsx(
            'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium',
            client.active
              ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
              : 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400'
          )}>
            <span className={clsx(
              'w-1.5 h-1.5 rounded-full',
              client.active ? 'bg-green-500' : 'bg-gray-400'
            )} />
            {client.active ? 'Online' : 'Offline'}
          </span>
        </DetailRow>

        <DetailRow label="IP Address">
          <span className="font-mono">{client.ip_address || '—'}</span>
          {client.ip_address && client.ip_source === 'snmp' && (
            <span className="text-[11px] text-gray-400 dark:text-slate-500" title="Read from a gateway's ARP table over SNMP">from the gateway</span>
          )}
          {client.ip_address && client.ip_source === 'firewall' && (
            <span className="text-[11px] text-gray-400 dark:text-slate-500" title="Read from the firewall's own API">from the firewall</span>
          )}
          {client.ip_address && client.ip_source === 'unifi' && (
            <span className="text-[11px] text-gray-400 dark:text-slate-500" title="Reported by a UniFi console">from UniFi</span>
          )}
          {client.ip_address && client.client_type !== 'vpn' && <ClientLeaseStatus client={client} canWrite={canWrite} />}
          {/* Firewall address lists for this address (#145). */}
          {canWrite && client.ip_address && (
            <button type="button" onClick={() => setListsOpen(true)}
              className="ml-2 text-xs text-blue-600 dark:text-blue-400 hover:underline">Address lists</button>
          )}
          {listsOpen && client.ip_address && (
            <ClientAddressLists address={client.ip_address} defaultDeviceId={client.device_id}
              clientName={client.custom_name || client.hostname || client.mac_address} onClose={() => setListsOpen(false)} />
          )}
        </DetailRow>

        {client.client_type === 'vpn' ? (<>
          {/* A VPN user has no MAC: what the VPN server says about the session. */}
          <DetailRow label={sessionClientKind(client.vpn?.service)}><span className="font-mono">{client.vpn?.user ?? client.hostname ?? '—'}</span></DetailRow>
          <DetailRow label="Protocol">{client.vpn ? vpnServiceLabel(client.vpn.service) : '—'}</DetailRow>
          <DetailRow label="Connected from"><span className="font-mono">{client.vpn?.remote || '—'}</span></DetailRow>
          {client.vpn?.since && (
            <DetailRow label="Connected since">
              <span title={new Date(client.vpn.since).toLocaleString()}>{formatDistanceToNow(new Date(client.vpn.since), { addSuffix: true })}</span>
            </DetailRow>
          )}
          {client.vpn?.handshake_at && (
            <DetailRow label="Last handshake">
              <span title={new Date(client.vpn.handshake_at).toLocaleString()}>{formatDistanceToNow(new Date(client.vpn.handshake_at), { addSuffix: true })}</span>
            </DetailRow>
          )}
          {client.vpn?.detail && (
            <DetailRow label={client.vpn.service === 'ipsec' ? 'State' : 'Encryption'}>{client.vpn.detail}</DetailRow>
          )}
        </>) : (
          <DetailRow label="MAC Address">
            <span className="font-mono">{client.mac_address}</span>
          </DetailRow>
        )}

        {client.vendor && (
          <DetailRow label="Vendor">{client.vendor}</DetailRow>
        )}

        {/* Device category — auto-fingerprinted, user-overridable */}
        <DetailRow label="Device type">
          <div className="flex items-center gap-2 min-w-0">
            {canWrite ? (
              <select
                className="input py-0.5 text-xs w-auto max-w-[220px]"
                value={client.custom_category ?? ''}
                onChange={(e) => categoryMutation.mutate(e.target.value === '' ? null : e.target.value)}
                disabled={categoryMutation.isPending}
              >
                <option value="">
                  Automatic — {CATEGORY_META[client.auto_category ?? 'unknown']?.label ?? 'Unknown'}
                </option>
                {SELECTABLE_CATEGORIES.filter(c => c !== 'unknown').map(c => (
                  <option key={c} value={c}>{CATEGORY_META[c].label}</option>
                ))}
              </select>
            ) : (
              <span>{CATEGORY_META[client.device_category ?? 'unknown']?.label ?? 'Unknown'}</span>
            )}
            {client.custom_category && (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex-shrink-0"
                title={`Auto-detected as: ${CATEGORY_META[client.auto_category ?? 'unknown']?.label ?? 'Unknown'}`}>
                manual
              </span>
            )}
            {categoryMutation.isPending && <span className="text-xs text-gray-400">saving…</span>}
          </div>
        </DetailRow>

        <DetailRow label="Type">
          <span className={clsx(
            'capitalize',
            client.client_type === 'wireless' ? 'text-purple-600 dark:text-purple-400'
              : client.client_type === 'vpn' ? 'text-teal-600 dark:text-teal-400' : 'text-blue-600 dark:text-blue-400'
          )}>
            {client.client_type === 'vpn' ? (client.vpn?.service === 'pppoe' ? 'PPPoE' : 'VPN') : client.client_type || '—'}
          </span>
        </DetailRow>

        {client.signal_strength != null && (
          <DetailRow label="Signal">
            <span className={clsx('font-medium', signalColor(client.signal_strength))}>
              {client.signal_strength} dBm
              <span className="ml-1 font-normal opacity-75">({signalLabel(client.signal_strength)})</span>
            </span>
          </DetailRow>
        )}

        {formatRatePair(client.tx_rate_bps, client.rx_rate_bps) && (
          <DetailRow label="Link rate">
            <span title="From the access point's side: TX is towards the client, RX from it">
              {formatRatePair(client.tx_rate_bps, client.rx_rate_bps)}
            </span>
          </DetailRow>
        )}

        {client.vlan_id != null && (
          <DetailRow label="VLAN">
            <span className="font-mono">
              {client.vlan_id}
              {client.vlan_name && (
                <span className="ml-1.5 font-sans text-gray-500 dark:text-slate-400">({client.vlan_name})</span>
              )}
            </span>
          </DetailRow>
        )}

        {/* The device the client is connected to, the one the port below is on. */}
        <DetailRow label="Device">
          {client.device_id && client.device_name ? (
            <Link to={`/devices/${client.device_id}`} title={client.device_name}
              className="text-blue-600 dark:text-blue-400 hover:underline break-words">
              {client.device_name}
            </Link>
          ) : (client.device_name || '—')}
        </DetailRow>

        <DetailRow label="Interface">
          <span className="font-mono">{client.interface_name || '—'}</span>
        </DetailRow>

        {/* Where a UniFi console sees it (1.2): the access point or switch it's really on. */}
        {client.unifi?.device_name && (
          <DetailRow label="UniFi">
            {client.unifi.device_id != null ? (
              <Link to={`/unifi-devices/${client.unifi.device_id}`} className="text-blue-600 dark:text-blue-400 hover:underline break-words">
                {client.unifi.device_name}
              </Link>
            ) : client.unifi.device_name}
            <span className="ml-1.5 text-[11px] text-gray-400 dark:text-slate-500">{client.unifi.wired ? 'wired' : 'Wi-Fi'}, by its console</span>
          </DetailRow>
        )}

        {client.ssid && (
          <DetailRow label="SSID">{client.ssid}</DetailRow>
        )}

        {client.client_type === 'wireless' && radioBand(client.radio_frequency, client.radio_band) && (
          <DetailRow label="Band">{radioBand(client.radio_frequency, client.radio_band)}</DetailRow>
        )}

        <DetailRow label="Last Seen">
          {client.last_seen
            ? formatDistanceToNow(new Date(client.last_seen), { addSuffix: true })
            : '—'}
        </DetailRow>
      </div>

      {canWrite && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
            {/* Not for a VPN user, who has no MAC. */}
            {!isVpn && (
              <ActionButton icon={Power} tone="text-blue-600 dark:text-blue-400" onClick={() => void handleWol()} disabled={wolStatus === 'sending'}
                title="Wake on LAN: sends a magic packet to wake this client">
                {wolStatus === 'sending' ? 'Sending…' : 'Wake'}
              </ActionButton>
            )}
            {/* Off its access point (#338). */}
            {client.client_type === 'wireless' && client.active && (
              <ActionButton icon={WifiOff} tone="text-amber-600 dark:text-amber-400" onClick={() => void handleDisconnect()} disabled={kick.busy}
                title="Disconnect it from its access point, as WinBox does. It normally reconnects within seconds">
                {kick.busy ? 'Disconnecting…' : 'Disconnect'}
              </ActionButton>
            )}
            {!isVpn && blockInfo && !blockInfo.block && (
              <ActionButton icon={Ban} tone="text-red-600 dark:text-red-400" onClick={() => setPanel(panel === 'block' ? null : 'block')} open={panel === 'block'}
                disabled={!!blockInfo.refusal || blockInfo.targets.length === 0}
                title={blockInfo.refusal ?? (blockInfo.targets.length === 0 ? 'No router or access point in its site is managed' : 'Block this client on its router and the site’s Wi-Fi, for a while or until unblocked')}>
                Block
              </ActionButton>
            )}
            {client.ip_address && client.device_id && (
              <ActionButton icon={Gauge} tone="text-emerald-600 dark:text-emerald-400" onClick={() => setPanel(panel === 'limit' ? null : 'limit')} open={panel === 'limit'}
                title="Limit this client’s bandwidth">
                Limit
              </ActionButton>
            )}
          </div>
          <div role="status" className="text-[11px] empty:hidden">
            {wolStatus === 'sent' && <p className="text-green-600 dark:text-green-400">Magic packet sent.</p>}
            {wolStatus === 'error' && <p className="text-red-600 dark:text-red-400">The magic packet couldn&apos;t be sent.</p>}
            {kick.message && <p className={kick.ok ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>{kick.message}</p>}
          </div>
          {!isVpn && <ClientBlockCard mac={client.mac_address} name={name} open={panel === 'block'} onClose={() => setPanel(null)} />}
          {panel === 'limit' && client.ip_address && client.device_id && (
            <LimitBandwidth client={client} ip={client.ip_address} name={name} onClose={() => setPanel(null)} />
          )}
        </div>
      )}

      {/* Notes */}
      <div className="flex-1 flex flex-col">
        <textarea
          aria-label="Notes"
          rows={noteRows(notes)}
          readOnly={!canWrite}
          className={clsx(
            'w-full flex-1 max-h-40 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs text-gray-800 dark:text-slate-200 px-3 py-2 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 placeholder-gray-300 dark:placeholder-slate-600',
            !canWrite && 'opacity-60 cursor-not-allowed'
          )}
          placeholder={canWrite ? 'Add notes about this client…' : 'No notes'}
          value={notes}
          onChange={e => { if (canWrite) { setNotes(e.target.value); setNotesChanged(true); } }}
        />
        {canWrite && notesChanged && (
          <button
            onClick={() => notesMutation.mutate()}
            disabled={notesMutation.isPending}
            className="mt-1.5 self-start flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            {notesMutation.isPending ? 'Saving…' : 'Save notes'}
          </button>
        )}
        {notesMutation.isError && (
          <p className="mt-1 text-[11px] text-red-500">Failed to save notes.</p>
        )}
      </div>
    </div>
  );
}

// ─── Traffic Graph ────────────────────────────────────────────────────────────

function TrafficCard({ mac }: { mac: string }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [range, setRange] = useRememberedRange<'2h' | '24h' | '7d'>('client-traffic', '24h', ['2h', '24h', '7d']);

  const { data: points = [], isLoading } = useQuery({
    queryKey: ['client-traffic', mac, range],
    queryFn: () => clientsApi.getTraffic(mac, range).then(r => r.data),
    refetchInterval: 60_000,
  });

  const ranges = [
    { value: '2h', label: '2h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
  ] as const;

  // Volume per point, or bits per second (Settings → Preferences → Appearance).
  const tf = trafficFormat(useThemeStore((s) => s.trafficUnits), String);
  const chartData = points.map(p => ({
    time: p.time,
    Upload: tf.bytes(p.tx_bytes, p.seconds),
    Download: tf.bytes(p.rx_bytes, p.seconds),
    label: range === '7d' ? formatDateTime(parseISO(p.time), { year: undefined }) : formatTime(parseISO(p.time)),
  }));

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-800 dark:text-white flex items-center gap-2">
          <Activity className="w-4 h-4 text-gray-400" />
          Wireless Usage
        </h2>
        <div className="flex gap-1">
          {ranges.map(r => (
            <button
              key={r.value}
              onClick={() => setRange(r.value)}
              className={clsx(
                'px-2 py-1 text-xs rounded font-medium transition-colors',
                range === r.value
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700'
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="h-48 bg-gray-100 dark:bg-slate-700/40 rounded animate-pulse" />
      ) : chartData.length === 0 ? (
        <div className="h-48 flex flex-col items-center justify-center gap-2 text-gray-400 dark:text-slate-500 text-xs bg-gray-50 dark:bg-slate-800/50 rounded">
          <Activity className="w-6 h-6 opacity-30" />
          No traffic data yet for this range
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={200}>
          <AreaChart data={chartData} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" className="opacity-20" />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10 }}
              interval="preserveStartEnd"
            />
            <YAxis
              tickFormatter={(v) => tf.bytesLabel(v)}
              tick={{ fontSize: 10 }}
              width={tf.rate ? 70 : 60}
            />
            <Tooltip
              {...chartTooltip}
              formatter={(value, name) => [tf.bytesLabel(Number(value)), name]}
            />
            <Legend wrapperStyle={{ fontSize: '11px' }} itemSorter={inDeclaredOrder(['Upload', 'Download'])} />
            <Area
              type="monotone"
              dataKey="Upload"
              stroke="#3b82f6"
              fill="#3b82f620"
              strokeWidth={1.5}
              dot={false}
            />
            <Area
              type="monotone"
              dataKey="Download"
              stroke="#8b5cf6"
              fill="#8b5cf620"
              strokeWidth={1.5}
              dot={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}

// ─── App Traffic (NetFlow) ────────────────────────────────────────────────────

const APP_COLORS = [
  '#3b82f6', '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#06b6d4',
  '#ec4899', '#84cc16', '#f97316', '#6366f1', '#14b8a6', '#a855f7',
];

function AppTrafficCard({ mac }: { mac: string }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [range, setRange] = useRememberedRange<'2h' | '24h' | '7d'>('client-apps', '24h', ['2h', '24h', '7d']);

  const { data, isLoading } = useQuery({
    queryKey: ['client-app-traffic', mac, range],
    queryFn: () => trafficApi.client(mac, range).then(r => r.data),
    refetchInterval: 60_000,
  });

  const series = data?.series ?? [];
  const apps = data?.apps ?? [];

  // NetFlow data only exists for clients on networks with export enabled. Latch
  // on the first non-empty result so the card stays mounted once it has shown
  // data — otherwise switching to a range with no traffic (e.g. an idle client
  // over the last 2h) would unmount the whole card, range buttons and all.
  // Setting state during render (guarded) is React's recommended way to derive
  // sticky state without an effect.
  const [hadData, setHadData] = useState(false);
  if (!hadData && (series.length > 0 || apps.length > 0)) setHadData(true);
  const [showDestinations, setShowDestinations] = useState<'where' | 'names' | null>(null);
  // Volume per point, or bits per second (Settings → Preferences → Appearance).
  const tf = trafficFormat(useThemeStore((s) => s.trafficUnits), String);
  if (!isLoading && series.length === 0 && apps.length === 0 && !hadData) return null;

  const ranges = [
    { value: '2h', label: '2h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
  ] as const;

  const chartData = series.map(p => ({
    time: p.time,
    Upload: tf.bytes(p.upload, p.seconds),
    Download: tf.bytes(p.download, p.seconds),
    label: range === '7d' ? formatDateTime(parseISO(p.time), { year: undefined }) : formatTime(parseISO(p.time)),
  }));

  const totalAppBytes = apps.reduce((s, a) => s + a.bytes, 0);

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-800 dark:text-white flex items-center gap-2">
          <Activity className="w-4 h-4 text-gray-400" />
          App Traffic
          <span className="text-xs font-normal text-gray-400 dark:text-slate-500">(NetFlow)</span>
        </h2>
        <div className="flex gap-1">
          {ranges.map(r => (
            <button
              key={r.value}
              onClick={() => setRange(r.value)}
              className={clsx(
                'px-2 py-1 text-xs rounded font-medium transition-colors',
                range === r.value
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700'
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="h-48 bg-gray-100 dark:bg-slate-700/40 rounded animate-pulse" />
      ) : chartData.length === 0 && apps.length === 0 ? (
        <div className="h-48 flex flex-col items-center justify-center gap-2 text-gray-400 dark:text-slate-500 text-xs bg-gray-50 dark:bg-slate-800/50 rounded">
          <Activity className="w-6 h-6 opacity-30" />
          No traffic data yet for this range
        </div>
      ) : (
        <>
          {chartData.length > 0 && (
            <ResponsiveContainer width="100%" height={180}>
              <AreaChart data={chartData} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-20" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10 }}
                  interval="preserveStartEnd"
                />
                <YAxis
                  tickFormatter={(v) => tf.bytesLabel(v)}
                  tick={{ fontSize: 10 }}
                  width={tf.rate ? 70 : 60}
                />
                <Tooltip
                  {...chartTooltip}
                  formatter={(value, name) => [tf.bytesLabel(Number(value)), name]}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Area type="monotone" dataKey="Download" stroke="#3b82f6" fill="#3b82f620" strokeWidth={1.5} dot={false} />
                <Area type="monotone" dataKey="Upload" stroke="#8b5cf6" fill="#8b5cf620" strokeWidth={1.5} dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          )}

          {apps.length > 0 && (
            <div className="space-y-1.5">
              {apps.slice(0, 8).map((a, i) => (
                <div key={a.app} className="flex items-center gap-2 text-xs">
                  <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: APP_COLORS[i % APP_COLORS.length] }} />
                  <span className="text-gray-700 dark:text-slate-300 flex-1 truncate">{a.app}</span>
                  <span className="text-gray-400 dark:text-slate-500">
                    {totalAppBytes > 0 ? `${((a.bytes / totalAppBytes) * 100).toFixed(1)}%` : ''}
                  </span>
                  <span className="font-medium text-gray-900 dark:text-white w-16 text-right">{formatBytes(a.bytes)}</span>
                </div>
              ))}
            </div>
          )}

          {/* Where this client's traffic goes (#366 step 2) */}
          <div className="border-t border-gray-100 dark:border-slate-800 pt-2">
            <div className="flex gap-4">
              <button type="button" onClick={() => setShowDestinations(showDestinations === 'where' ? null : 'where')}
                className="text-xs font-medium text-teal-600 dark:text-teal-400 hover:underline">
                {showDestinations === 'where' ? 'Hide where it goes' : 'Where it goes'}
              </button>
              <button type="button" onClick={() => setShowDestinations(showDestinations === 'names' ? null : 'names')}
                className="text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline">
                {showDestinations === 'names' ? 'Hide names looked up' : 'Names looked up'}
              </button>
            </div>
            {showDestinations === 'where' && (
              <div className="-mx-5 mt-1">
                <DestinationsList range={range} mac={mac} limit={20} className="max-h-[24rem] overflow-y-auto" />
              </div>
            )}
            {showDestinations === 'names' && (
              <div className="-mx-5 mt-1">
                <DnsNamesList range={range} mac={mac} limit={30} className="max-h-[24rem] overflow-y-auto" />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Signal Strength Graph ────────────────────────────────────────────────────

function qualityColor(dbm: number): string {
  if (dbm >= -55) return '#22c55e';  // green-500
  if (dbm >= -65) return '#84cc16';  // lime-500
  if (dbm >= -75) return '#eab308';  // yellow-500
  return '#ef4444';                  // red-500
}

function SignalCard({ mac }: { mac: string }) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const [range, setRange] = useRememberedRange<'2h' | '24h' | '7d'>('client-signal', '24h', ['2h', '24h', '7d']);

  const { data: signal, isLoading } = useQuery({
    queryKey: ['client-signal', mac, range],
    queryFn: () => clientsApi.getSignal(mac, range).then(r => r.data),
    refetchInterval: 60_000,
  });

  const ranges = [
    { value: '2h', label: '2h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
  ] as const;

  // Bars must grow upward from 0, but dBm values are all negative.
  // Offset each value so 0 = worst possible signal (-100 dBm), higher = stronger.
  // Y-axis tickFormatter converts back to real dBm for display.
  const BASELINE = -100;
  const chartData = (signal?.points ?? []).map((p: SignalPoint) => ({
    ...p,
    label: range === '7d' ? formatDateTime(parseISO(p.time), { year: undefined }) : formatTime(parseISO(p.time)),
    bar_value: p.signal_strength === null ? null : p.signal_strength - BASELINE,   // always positive
  }));

  // Reference line Y values are also offset
  const refExcellent = -55 - BASELINE; // 45
  const refGood      = -65 - BASELINE; // 35
  const refFair      = -75 - BASELINE; // 25

  // Domain: 0 to just above the highest reading
  const values = chartData.map(p => p.bar_value).filter((v): v is number => v !== null);
  const yDomainMax = values.length ? Math.min(BASELINE * -1, Math.max(...values) + 3) : 80;

  return (
    <div className="card p-4 flex-1 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-800 dark:text-white flex items-center gap-2">
          <Activity className="w-4 h-4 text-gray-400" />
          Signal Strength
        </h2>
        <div className="flex gap-1">
          {ranges.map(r => (
            <button
              key={r.value}
              onClick={() => setRange(r.value)}
              className={clsx(
                'px-2 py-1 text-xs rounded font-medium transition-colors',
                range === r.value
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700'
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="h-48 bg-gray-100 dark:bg-slate-700/40 rounded animate-pulse" />
      ) : chartData.length === 0 ? (
        <div className="h-48 flex flex-col items-center justify-center gap-2 text-gray-400 dark:text-slate-500 text-xs bg-gray-50 dark:bg-slate-800/50 rounded">
          <Activity className="w-6 h-6 opacity-30" />
          No signal data yet for this range
        </div>
      ) : (
        <>
          {/* Grows so the card ends level with Client Details beside it. */}
          <div className="relative flex-1 min-h-[200px]"><div className="absolute inset-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 8, right: 56, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="opacity-20" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10 }}
                interval="preserveStartEnd"
              />
              <YAxis
                domain={[0, yDomainMax]}
                tickFormatter={(v) => `${v + BASELINE}`}
                tick={{ fontSize: 10 }}
                width={48}
                label={{ value: 'dBm', angle: -90, position: 'insideLeft', fontSize: 10 }}
              />
              <Tooltip
                {...pieTooltip}
                formatter={(_v, _n, props: { payload?: { signal_strength: number | null } }) =>
                  [`${props.payload?.signal_strength ?? ''} dBm`, 'Signal']
                }
              />
              {/* Quality threshold reference lines (offset to bar scale), named
                  in the margin to the right: drawn over bars of their own
                  color, the names couldn't be read (Discussion #85). */}
              <ReferenceLine y={refExcellent} stroke="#22c55e" strokeDasharray="3 3" strokeOpacity={0.6}
                label={{ value: 'Excellent', position: 'right', fontSize: 10 }} />
              <ReferenceLine y={refGood} stroke="#84cc16" strokeDasharray="3 3" strokeOpacity={0.6}
                label={{ value: 'Good', position: 'right', fontSize: 10 }} />
              <ReferenceLine y={refFair} stroke="#eab308" strokeDasharray="3 3" strokeOpacity={0.6}
                label={{ value: 'Fair', position: 'right', fontSize: 10 }} />
              <Bar dataKey="bar_value" name="Signal" radius={[2, 2, 0, 0]}>
                {chartData.map((entry, i) => (
                  <Cell key={i} fill={qualityColor(entry.signal_strength ?? BASELINE)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          </div></div>
          <div className="flex items-center gap-4 text-[10px] text-gray-500 dark:text-slate-400">
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-green-500 inline-block" />≥ −55 dBm Excellent</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-lime-500 inline-block" />≥ −65 Good</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-yellow-500 inline-block" />≥ −75 Fair</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-red-500 inline-block" />Poor</span>
          </div>
          {signal?.left_out.map((u) => <p key={u.ap} className="text-[11px] text-gray-500 dark:text-slate-400">{unreadableText(u)}</p>)}
        </>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function ClientDetailPage() {
  const { mac: rawMac } = useParams<{ mac: string }>();
  // Only a MAC address is used from the URL (outside review U13): anything
  // else, such as an encoded path, never reaches an API call.
  const macParts = (rawMac ?? '').split(/[:-]/);
  // Or a VPN user's key (vpn- and 13 hex characters): they have no MAC.
  const mac = (macParts.length === 6 && macParts.every((p) => /^[0-9A-Fa-f]{2}$/.test(p))) || isVpnKey(rawMac) ? rawMac : undefined;
  const navigate = useNavigate();
  const canWrite = useCanWrite();

  const { data: client, isLoading, isError } = useQuery({
    queryKey: ['client-detail', mac],
    queryFn: () => clientsApi.get(mac!).then(r => r.data),
    enabled: !!mac,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-400">
        Loading client…
      </div>
    );
  }

  if (isError || !client) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3 text-gray-400">
        <AlertCircle className="w-8 h-8" />
        <p>Client not found.</p>
        <button onClick={() => navigate(-1)} className="btn-secondary text-sm">Go back</button>
      </div>
    );
  }

  const displayName = client.custom_name || client.hostname || client.mac_address;
  // Its Wi-Fi history stays when it's offline or seen only by wire now (#712).
  const onWifi = client.client_type === 'wireless' || !!client.wifi_last_seen;

  return (
    <div className="space-y-4">
      {/* Breadcrumb / back */}
      <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400">
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-1 hover:text-gray-700 dark:hover:text-slate-200 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
        <span>/</span>
        <Link to="/clients" className="hover:text-gray-700 dark:hover:text-slate-200 transition-colors">
          Clients
        </Link>
        <span>/</span>
        <span className="text-gray-700 dark:text-slate-200 font-medium truncate">{displayName}</span>
      </div>

      {/* Header */}
      <div className="flex items-center gap-3">
        <div className={clsx(
          'w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0',
          client.active
            ? 'bg-green-100 dark:bg-green-900/30'
            : 'bg-gray-100 dark:bg-slate-700'
        )}>
          {client.client_type === 'wireless'
            ? <Wifi className={clsx('w-5 h-5', client.active ? 'text-green-600 dark:text-green-400' : 'text-gray-400')} />
            : client.client_type === 'vpn'
              ? <KeyRound className={clsx('w-5 h-5', client.active ? 'text-green-600 dark:text-green-400' : 'text-gray-400')} />
              : <Network className={clsx('w-5 h-5', client.active ? 'text-green-600 dark:text-green-400' : 'text-gray-400')} />
          }
        </div>
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">{displayName}</h1>
          {client.client_type === 'vpn'
            ? <p className="text-sm text-gray-500 dark:text-slate-400">{sessionClientKind(client.vpn?.service)}{client.vpn && client.vpn.service !== 'pppoe' ? ` · ${vpnServiceLabel(client.vpn.service)}` : ''}</p>
            : <p className="text-sm text-gray-500 dark:text-slate-400 font-mono">{client.mac_address}</p>}
        </div>
        <span className={clsx(
          'ml-auto px-2.5 py-1 rounded-full text-xs font-semibold',
          client.active
            ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
            : 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400'
        )}>
          {client.active ? 'Online' : 'Offline'}
        </span>
      </div>

      {/* Connectivity timeline */}
      <ConnectivityTimeline mac={mac!} />

      {client.client_type !== 'vpn' && <ClientMonitorCard mac={client.mac_address} canWrite={canWrite} />}

      {/* Connection diagram */}
      <ConnectionDiagram client={client} />

      {/* Details on left; Traffic + Signal stacked on right */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ClientDetailsCard client={client} canWrite={canWrite} />
        <div className="flex flex-col gap-4">
          <AppTrafficCard mac={client.mac_address} />
          {onWifi && (
            <>
              <TrafficCard mac={mac!} />
              <SignalCard mac={mac!} />
            </>
          )}
        </div>
      </div>

      {/* Across the page: its timeline has a lane per access point. */}
      {onWifi && <RoamingCard mac={client.mac_address} lastOn={client.active ? null : client.wifi_last_seen} />}
    </div>
  );
}
