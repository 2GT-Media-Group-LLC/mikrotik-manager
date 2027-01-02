import { reasonText, shortStatus } from '../../utils/pingMonitor';
import { createContext, useContext } from 'react';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { Handle, Position } from '@xyflow/react';
import {
  Users, Wifi, Cable, Globe, Router, Shield, Network, Server, HardDrive, Printer, Camera, Phone, Monitor, Cloud, Box, ChevronDown, ChevronUp,
  RadioTower,
} from 'lucide-react';
import clsx from 'clsx';
import type { TopologyDevice, ExternalTopologyNode, TopologyNode, TopologyClient, GatewayWan } from '../../types';
import { capsLabel, neighbourType } from '../../utils/neighbourType';
import { shortAddress } from '../../utils/deviceAddress';
import { ROLE_KIND, roleLabel } from '../../utils/snmpDevices';
import type { SnmpRole } from '../../services/api';

/** The node cards on the topology map (#147). */

// ─── Helpers ─────────────────────────────────────────────────────────────────

export const statusColor: Record<string, string> = {
  online: '#22c55e',
  offline: '#ef4444',
  unknown: '#94a3b8',
};

/** Characters of an address that fit a full card's width, and a compact tile's (#635). */
const CARD_CHARS = 24;
const TILE_CHARS = 21;

const deviceIcon: Record<string, string> = {
  router: '⇌',
  switch: '⊞',
  wireless_ap: '⊙',
  wisp: '⊙',
  other: '◈',
};

/** Kinds of node you can add by hand (#147), with their icon and label. */
export const NODE_KINDS: { kind: string; label: string; Icon: typeof Globe }[] = [
  { kind: 'modem', label: 'ISP modem / ONT', Icon: Globe },
  { kind: 'cloud', label: 'Internet / WAN', Icon: Cloud },
  { kind: 'router', label: 'Router (other vendor)', Icon: Router },
  { kind: 'firewall', label: 'Firewall', Icon: Shield },
  { kind: 'switch', label: 'Unmanaged switch', Icon: Network },
  { kind: 'ap', label: 'Access point (other vendor)', Icon: Wifi },
  { kind: 'server', label: 'Server', Icon: Server },
  { kind: 'nas', label: 'NAS / storage', Icon: HardDrive },
  { kind: 'printer', label: 'Printer', Icon: Printer },
  { kind: 'camera', label: 'Camera / NVR', Icon: Camera },
  { kind: 'phone', label: 'Phone system', Icon: Phone },
  { kind: 'computer', label: 'Computer', Icon: Monitor },
  { kind: 'other', label: 'Other', Icon: Box },
];
export const kindInfo = (kind: string) => NODE_KINDS.find((k) => k.kind === kind) ?? NODE_KINDS[NODE_KINDS.length - 1];

// Pure, so the map builder can use them too; kept importable from here.
export { capsLabel, neighbourType };

/** Icons for the compact view (#367): by device type, and for a neighbour by what it is. */
const DEVICE_ICONS: Record<string, typeof Globe> = { router: Router, switch: Network, wireless_ap: Wifi, wisp: RadioTower, other: Box };
const NEIGHBOUR_ICONS: Record<string, typeof Globe> = { AP: Wifi, Switch: Network, Router: Router, Computer: Monitor, Phone: Phone };

/**
 * The compact view's tile (#367): an icon with a status dot, a role chip
 * above, the name and address below. The rest is in the hover.
 */
function Tile({ Icon, badge, dot, chip, name, sub, title, look, ring }: {
  Icon: typeof Globe;
  /** A small second icon on the tile: Wi-Fi on a CAPsMAN controller. */
  badge?: typeof Globe;
  dot?: string;
  chip?: string | null;
  name: string;
  sub?: string | null;
  title: string;
  look: 'device' | 'neighbour' | 'manual';
  /** Border color of a device tile: amber for the spanning-tree root. */
  ring?: string;
}) {
  const Badge = badge;
  const tile = look === 'device'
    ? (ring ? { border: `2px solid ${ring}` } : undefined)
    : { border: `1.5px dashed ${look === 'manual' ? '#8b5cf6' : '#94a3b8'}` };
  return (
    <div className="w-[136px] flex flex-col items-center text-center select-none" title={title}>
      {chip && (
        <span className={clsx('mb-1 px-1.5 py-px rounded-full text-[10px] font-medium leading-tight whitespace-nowrap max-w-full truncate border',
          look === 'device' ? 'border-teal-300 text-teal-700 bg-teal-50 dark:border-teal-700 dark:text-teal-300 dark:bg-teal-900/30'
            : 'border-gray-300 text-gray-500 bg-gray-50 dark:border-slate-600 dark:text-slate-400 dark:bg-slate-800')}>
          {chip}
        </span>
      )}
      <div className={clsx('relative w-11 h-11 rounded-xl flex items-center justify-center shadow-sm',
        look === 'device' ? clsx('bg-white dark:bg-slate-700 text-gray-700 dark:text-slate-100', !ring && 'border border-gray-300 dark:border-slate-500')
          : look === 'manual' ? 'bg-white dark:bg-slate-800 text-violet-500' : 'bg-gray-100 dark:bg-slate-700/60 text-gray-400 dark:text-slate-400')}
        style={tile}>
        <Icon className="w-5 h-5" />
        {Badge && <Badge className="absolute -bottom-1 -right-1 w-3.5 h-3.5 p-px rounded-full bg-white dark:bg-slate-800 text-sky-500" />}
        {dot && <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900" style={{ background: dot }} />}
      </div>
      <div className={clsx('mt-1 text-[11px] font-semibold leading-tight [overflow-wrap:anywhere]',
        look === 'neighbour' ? 'text-gray-500 dark:text-slate-400' : 'text-gray-900 dark:text-white')}>{name}</div>
      {sub && <div className="text-[10px] font-mono text-gray-400 dark:text-slate-500 truncate max-w-full">{shortAddress(sub, TILE_CHARS)}</div>}
    </div>
  );
}

/** The role chip above a device's tile: what it does in the network. */
export function deviceRole(d: { gateway?: boolean; isRootBridge?: boolean; wifi_role?: string | null }): string | null {
  const parts: string[] = [];
  if (d.gateway) parts.push('Gateway');
  if (d.wifi_role === 'controller' || d.wifi_role === 'controller_cap') parts.push('CAPsMAN');
  else if (d.wifi_role === 'cap') parts.push('CAP');
  if (d.isRootBridge) parts.push('STP root');
  return parts.length ? parts.join(' · ') : null;
}

const handleStyle = { opacity: 0, width: 10, height: 10, zIndex: 50 };
const handleStyleVisible = { width: 12, height: 12, background: '#3b82f6', border: '2px solid #fff', zIndex: 50, cursor: 'crosshair' };

/** Four handles: top/left take edges in, bottom/right send them; ids pick a side for parallel cables. */
function Handles({ connectable }: { connectable: boolean }) {
  const s = connectable ? handleStyleVisible : handleStyle;
  return (
    <>
      <Handle id="t" type="target" position={Position.Top} isConnectable={connectable} style={s} />
      <Handle id="l" type="target" position={Position.Left} isConnectable={connectable} style={s} />
      <Handle id="b" type="source" position={Position.Bottom} isConnectable={connectable} style={s} />
      <Handle id="r" type="source" position={Position.Right} isConnectable={connectable} style={s} />
    </>
  );
}

// ─── Node components ──────────────────────────────────────────────────────────

/** A topology viewer's map (D85): nothing opens, so no "Double-click to open". */
export const ViewOnlyContext = createContext(false);

function DeviceNode({ data }: { data: Record<string, unknown> }) {
  const device = data as unknown as TopologyDevice & {
    isRootBridge: boolean; connectMode: boolean; orphan: boolean; stpNote: string | null; gateway?: boolean; compact?: boolean;
  };
  const viewOnly = useContext(ViewOnlyContext);
  if (device.compact) {
    const controller = device.wifi_role === 'controller' || device.wifi_role === 'controller_cap';
    const title = [
      device.name, device.ip_address, device.model, device.ros_version ? `RouterOS ${device.ros_version}` : null,
      device.isRootBridge ? 'Spanning-tree root bridge' : null, device.stpNote,
      device.orphan ? 'No known connections' : null, viewOnly ? null : 'Double-click to open',
    ].filter(Boolean).join('\n');
    return (
      <div className={clsx(device.orphan && 'opacity-60')}>
        <Handles connectable={!!device.connectMode} />
        <Tile Icon={DEVICE_ICONS[device.device_type] ?? Box} badge={controller && device.device_type !== 'wireless_ap' ? Wifi : undefined}
          dot={statusColor[device.status] ?? '#94a3b8'} chip={deviceRole(device)} name={device.name} sub={device.ip_address}
          title={title} look="device" ring={device.isRootBridge ? '#f59e0b' : undefined} />
      </div>
    );
  }
  // One width for every full card (device, neighbour, added by hand): the
  // layout places cards by slot, so a parent only sits centred over its
  // children when the cards are all as wide.
  return (
    <div
      className={clsx('card px-3 py-2 w-[200px] text-xs shadow-md select-none', device.orphan && 'opacity-60')}
      style={{
        borderColor: device.isRootBridge ? '#f59e0b' : statusColor[device.status] ?? '#94a3b8',
        borderWidth: device.isRootBridge ? 2 : 1,
      }}
    >
      <Handles connectable={!!device.connectMode} />
      {/* Names wrap rather than cut off, with the full name on hover (#363):
          site naming schemes run past 20 characters. */}
      <div className="flex items-start gap-1.5 mb-1">
        <span className="text-base leading-none">{deviceIcon[device.device_type] || '◈'}</span>
        <span className="w-2 h-2 mt-1 rounded-full flex-shrink-0" style={{ background: statusColor[device.status] ?? '#94a3b8' }} />
        <span className="font-semibold min-w-0 leading-tight [overflow-wrap:anywhere] text-gray-900 dark:text-white" title={device.name}>{device.name}</span>
        {device.isRootBridge && <span title="Spanning-tree root bridge" className="ml-auto text-amber-500 font-bold">★</span>}
      </div>
      {device.ip_address && <div className="font-mono text-gray-400 dark:text-slate-500 truncate" title={device.ip_address}>{shortAddress(device.ip_address, CARD_CHARS)}</div>}
      {device.model && <div className="text-gray-400 dark:text-slate-500 truncate">{device.model}</div>}
      {device.orphan && <div className="mt-1 text-orange-400 dark:text-orange-500 text-[10px]">No known connections</div>}
      {device.stpNote && <div className="mt-1 text-amber-600 dark:text-amber-400 text-[10px] leading-snug">{device.stpNote}</div>}
    </div>
  );
}

function ExternalNode({ data }: { data: Record<string, unknown> }) {
  const node = data as unknown as ExternalTopologyNode & { connectMode: boolean; overrideKind?: string | null; compact?: boolean; snmp?: { ok: boolean; role: SnmpRole; unifiId?: number; quiet?: boolean } };
  // A type set by hand (#260) wins over what discovery says; an SNMP device's role (#607) is its own label.
  const cl = node.snmp && node.overrideKind === ROLE_KIND[node.snmp.role] ? roleLabel(node.snmp.role)
    : node.overrideKind ? kindInfo(node.overrideKind).label : neighbourType(node.caps, node.platform, node.description);
  const gone = node.caps === 'gone';
  // An SNMP device (#607) or a UniFi one (1.2): read, not managed; double-click opens its page.
  const unifi = node.snmp?.unifiId != null;
  const how = node.snmp
    ? unifi
      ? (node.snmp.ok ? 'From its UniFi console · double-click to open' : node.snmp.quiet ? 'Offline since its UniFi console was added (no alerts)' : 'Its UniFi console reports it offline')
      : (node.snmp.ok ? 'Read over SNMP · double-click to open' : 'Read over SNMP, last read failed')
    : gone ? 'No longer seen by discovery' : 'Seen by discovery, not managed';
  // Up or down, as a managed device's dot: whether its last SNMP read worked.
  const snmpDot = node.snmp ? statusColor[node.snmp.ok ? 'online' : node.snmp.quiet ? 'unknown' : 'offline'] : undefined;
  if (node.compact) {
    const Icon = node.overrideKind ? kindInfo(node.overrideKind).Icon : NEIGHBOUR_ICONS[cl] ?? Box;
    const title = [node.name + (cl ? ` (${cl})` : ''), node.address, node.platform, node.description?.slice(0, 120),
      how].filter(Boolean).join('\n');
    return (
      <div>
        <Handles connectable={!!node.connectMode} />
        <Tile Icon={Icon} chip={node.snmp ? (unifi ? 'UniFi' : 'SNMP') : gone ? 'no longer seen' : 'not managed'} name={node.name} sub={node.address || null} title={title} look="neighbour"
          dot={snmpDot} />
      </div>
    );
  }
  return (
    <div className="px-3 py-2 w-[200px] text-xs rounded-lg bg-gray-100 dark:bg-slate-700/60 shadow-sm select-none" style={{ border: '1.5px dashed #94a3b8' }}>
      <Handles connectable={!!node.connectMode} />
      <div className="flex items-start gap-1.5 mb-1">
        <span className="text-base leading-none text-gray-400">◌</span>
        {snmpDot && <span className="w-2 h-2 mt-1 rounded-full flex-shrink-0" style={{ background: snmpDot }} />}
        <span className="font-semibold min-w-0 leading-tight [overflow-wrap:anywhere] text-gray-600 dark:text-slate-300" title={node.name}>{node.name}{cl ? ` (${cl})` : ''}</span>
      </div>
      {node.address && <div className="font-mono text-gray-400 dark:text-slate-500 truncate" title={node.address}>{shortAddress(node.address, CARD_CHARS)}</div>}
      {node.platform && <div className="text-gray-400 dark:text-slate-500 truncate" title={node.description || undefined}>{node.platform}</div>}
      <div className={node.snmp && !node.snmp.ok && !node.snmp.quiet ? 'text-red-500 mt-0.5' : 'text-gray-400 dark:text-slate-500 mt-0.5'}>{how}</div>
    </div>
  );
}

/** One WAN line: interface and public address, or "down". */
const wanLine = (w: GatewayWan) => [w.iface, w.address || null, w.up === false ? 'down' : null].filter(Boolean).join(' · ');

/** The ISPs behind a gateway's WANs, by name, once each. */
const ispNames = (wan: GatewayWan[]) => [...new Set(wan.map((w) => w.isp?.org).filter((o): o is string => !!o))];

/** A cloud outline, stretched to fill its box: the internet on the map. */
function CloudShape({ stroke, dashed }: { stroke: string; dashed?: boolean }) {
  return (
    <svg className="absolute inset-0 w-full h-full overflow-visible" viewBox="0 0 200 120" preserveAspectRatio="none" aria-hidden="true">
      <path
        d="M50 119 C20 119 4 98 10 76 C14 60 28 52 42 54 C44 30 66 12 92 18 C106 4 136 4 150 26 C172 22 194 42 190 64 C200 78 196 119 164 119 Z"
        className="fill-sky-50 dark:fill-sky-950/60" stroke={stroke} strokeWidth={2} strokeDasharray={dashed ? '6 4' : undefined}
        vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The internet above a site's SNMP gateway, drawn as a cloud: the ISP that
 * owns its WAN address, the WAN interfaces with that address, and whether
 * they're up by the gateway's last read.
 */
function InternetNode({ data }: { data: Record<string, unknown> }) {
  const node = data as unknown as { gateway: string; ok: boolean; wan: GatewayWan[]; compact?: boolean };
  const viewOnly = useContext(ViewOnlyContext);
  const down = node.wan.length > 0 && node.wan.every((w) => w.up === false);
  const dot = !node.ok ? '#94a3b8' : down ? '#ef4444' : node.wan.some((w) => w.up) ? '#22c55e' : '#94a3b8';
  const isps = ispNames(node.wan);
  const title = [
    `Internet, through ${node.gateway}`,
    ...node.wan.map((w) => `WAN ${wanLine(w)}${w.isp?.org ? ` (${w.isp.org}${w.isp.asn ? `, AS${w.isp.asn}` : ''})` : ''}`),
    node.wan.length ? null : 'The gateway reports no public address: behind an ISP modem or CGNAT',
    node.ok ? null : 'The gateway’s last SNMP read failed',
    viewOnly ? null : 'Double-click to open Gateways',
  ].filter(Boolean).join('\n');
  const stroke = down ? '#ef4444' : '#0ea5e9';
  return (
    <div className={clsx('relative flex flex-col items-center justify-center text-center select-none',
      node.compact ? 'w-[136px] h-[84px] px-4 pt-4 pb-1' : 'w-[200px] h-[120px] px-6 pt-6 pb-2')} title={title}>
      <CloudShape stroke={stroke} dashed={down} />
      <Handles connectable={false} />
      <div className="relative flex items-center gap-1">
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: dot }} />
        <span className={clsx('font-semibold text-gray-900 dark:text-white', node.compact ? 'text-[11px]' : 'text-xs')}>Internet</span>
      </div>
      {isps.length > 0 && (
        <div className={clsx('relative font-medium text-sky-700 dark:text-sky-300 leading-tight max-w-full truncate', node.compact ? 'text-[10px]' : 'text-[11px]')}>
          {isps.join(' · ')}
        </div>
      )}
      {!node.compact && node.wan.map((w) => (
        <div key={`${w.iface}-${w.address}`} className={clsx('relative text-[10px] font-mono max-w-full truncate', w.up === false ? 'text-red-500' : 'text-gray-500 dark:text-slate-400')}>
          {wanLine(w)}
        </div>
      ))}
      {node.compact && node.wan[0]?.address && (
        <div className="relative text-[10px] font-mono text-gray-500 dark:text-slate-400 max-w-full truncate">{node.wan[0].address}</div>
      )}
      {!node.wan.length && <div className="relative text-[10px] text-gray-500 dark:text-slate-400 truncate max-w-full">through {node.gateway}</div>}
    </div>
  );
}

/** A node added by hand (#147). */
function ManualNode({ data }: { data: Record<string, unknown> }) {
  const node = data as unknown as TopologyNode & { connectMode: boolean; orphan: boolean; compact?: boolean };
  const { Icon, label } = kindInfo(node.kind);
  const viewOnly = useContext(ViewOnlyContext);
  const hint = viewOnly ? null : 'Added by hand. Click to edit';
  // Ping monitoring (#708): a dot like a device's, and how fast it answers.
  const ping = node.monitor ?? null;
  const pingTitle = ping ? [`Ping: ${shortStatus(ping)}`, reasonText(ping.reason ?? null)].filter(Boolean).join('\n') : null;
  if (node.compact) {
    const title = [node.name, node.address, label, pingTitle, hint, node.orphan ? 'Not connected yet' : null].filter(Boolean).join('\n');
    return (
      <div className={clsx(!viewOnly && 'cursor-pointer', node.orphan && 'opacity-70')}>
        <Handles connectable={!!node.connectMode} />
        <Tile Icon={Icon} name={node.name} sub={node.address || null} title={title} look="manual"
          dot={ping ? statusColor[ping.state] : undefined} />
      </div>
    );
  }
  return (
    <div className={clsx('px-3 py-2 w-[200px] text-xs rounded-lg bg-white dark:bg-slate-800 shadow-sm select-none', !viewOnly && 'cursor-pointer', node.orphan && 'opacity-70')}
      style={{ border: '1.5px dashed #8b5cf6' }} title={[pingTitle, hint].filter(Boolean).join('\n') || undefined}>
      <Handles connectable={!!node.connectMode} />
      <div className="flex items-start gap-1.5 mb-1">
        <Icon className="w-3.5 h-3.5 mt-px text-violet-500 flex-shrink-0" />
        <span className="font-semibold min-w-0 leading-tight [overflow-wrap:anywhere] text-gray-900 dark:text-white">{node.name}</span>
      </div>
      {node.address && <div className="font-mono text-gray-400 dark:text-slate-500 truncate" title={node.address}>{shortAddress(node.address, CARD_CHARS)}</div>}
      <div className="text-violet-500/80 dark:text-violet-400/80">{label}</div>
      {ping && (
        <div className="flex items-center gap-1.5 text-gray-500 dark:text-slate-400">
          <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: statusColor[ping.state] }} />
          {shortStatus(ping)}
        </div>
      )}
      {node.orphan && <div className="mt-1 text-orange-400 text-[10px]">Not connected yet</div>}
    </div>
  );
}

/** "12 clients" under a switch or AP; click to show them one by one. */
function ClientGroupNode({ data }: { data: Record<string, unknown> }) {
  const g = data as { count: number; wireless: number; expanded?: boolean; label?: string; hosts?: boolean };
  // Computers whose network cards send LLDP, grouped under their switch (#367).
  if (g.hosts) {
    return (
      <div className="px-2.5 py-1.5 text-xs rounded-full bg-gray-100 dark:bg-slate-700/60 text-gray-600 dark:text-slate-300 shadow-sm select-none cursor-pointer flex items-center gap-1.5"
        style={{ border: '1.5px dashed #94a3b8' }}
        title={`${g.count} computers that send LLDP without a name or capabilities. ${g.expanded ? 'Click to fold them back into a count' : 'Click to show each'}. Name one to keep it on the map as its own card.`}>
        <Handles connectable={false} />
        <Monitor className="w-3.5 h-3.5 flex-shrink-0" />
        <span className="font-medium whitespace-nowrap">{g.count} hosts</span>
        {g.expanded ? <ChevronUp className="w-3 h-3 opacity-60" /> : <ChevronDown className="w-3 h-3 opacity-60" />}
      </div>
    );
  }
  return (
    <div className="px-2.5 py-1.5 text-xs rounded-full bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 shadow-sm select-none cursor-pointer flex items-center gap-1.5 max-w-[225px]"
      style={{ border: '1px solid #7dd3fc' }}
      title={`${g.label ? `${g.label}: ` : ''}${g.count} client${g.count === 1 ? '' : 's'}. ${g.expanded ? 'Click to fold them back into a count' : 'Click to show each client'}`}>
      <Handles connectable={false} />
      <Users className="w-3.5 h-3.5 flex-shrink-0" />
      {/* A long VLAN name is cut short; the whole of it is in the hover (#296). */}
      {g.label && <span className="font-semibold truncate min-w-0">{g.label} ·</span>}
      <span className="font-medium whitespace-nowrap flex-shrink-0">{g.count} client{g.count === 1 ? '' : 's'}</span>
      {g.wireless > 0 && <span className="text-sky-500/80 flex items-center gap-0.5"><Wifi className="w-3 h-3" />{g.wireless}</span>}
      {g.expanded ? <ChevronUp className="w-3 h-3 opacity-60" /> : <ChevronDown className="w-3 h-3 opacity-60" />}
    </div>
  );
}

/** What a client card's hover tells (#296): where and when it was seen. */
function clientHover(c: TopologyClient, formatDateTime: (value: string) => string): string {
  const lines = [
    c.name,
    c.ip ? `IP ${c.ip}` : null,
    `MAC ${c.mac}`,
    c.vendor ? `Vendor ${c.vendor}` : null,
    c.vlan ? `VLAN ${c.vlan.replace(/^VLAN\s+/i, '')}` : null,
    c.interface ? `${c.wireless ? 'Wireless on' : 'Port'} ${c.interface}` : (c.wireless ? 'Wireless' : 'Wired'),
    c.lastSeen ? `Last seen ${formatDateTime(c.lastSeen)}` : null,
    c.portKnown ? 'Click to open the client' : 'Only seen in ARP or on an uplink, so where it plugs in is a guess. Click to open the client',
  ];
  return lines.filter(Boolean).join('\n');
}

function ClientNode({ data }: { data: Record<string, unknown> }) {
  const { formatDateTime } = useDateTimeFormat();
  const c = data as unknown as TopologyClient;
  return (
    <div className="px-2.5 py-1.5 min-w-[120px] max-w-[170px] text-[11px] rounded-md bg-white dark:bg-slate-800 shadow-sm select-none cursor-pointer"
      style={{ border: '1px solid #bae6fd' }}
      title={clientHover(c, formatDateTime)}>
      <Handles connectable={false} />
      <div className="flex items-center gap-1">
        {c.wireless ? <Wifi className="w-3 h-3 text-sky-500 flex-shrink-0" /> : <Cable className="w-3 h-3 text-gray-400 flex-shrink-0" />}
        <span className="font-medium truncate text-gray-800 dark:text-slate-200">{c.name}</span>
      </div>
      {c.ip && <div className="font-mono text-gray-400 dark:text-slate-500 truncate">{c.ip}</div>}
      <div className="font-mono text-[10px] text-gray-400 dark:text-slate-500 truncate">{c.mac}</div>
      {c.vendor && c.vendor !== c.name && <div className="text-[10px] text-gray-400 dark:text-slate-500 truncate">{c.vendor}</div>}
      {!c.portKnown && <div className="text-[10px] text-gray-400 italic">port not known</div>}
    </div>
  );
}


export const nodeTypes = { device: DeviceNode, external: ExternalNode, manual: ManualNode, clientGroup: ClientGroupNode, client: ClientNode, internet: InternetNode };
