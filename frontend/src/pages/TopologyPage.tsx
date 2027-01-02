import { usePrinting, PRINT_PAGE_PX } from '../hooks/usePrinting';
import { flushSync } from 'react-dom';

/** The map's height on paper, in CSS pixels: most of an A4 or Letter page. */
const PRINT_MAP_HEIGHT = 860;
import { useCanWrite } from '../hooks/useCanWrite';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ReactFlow,
  getViewportForBounds,
  type Viewport,
  MiniMap,
  Controls,
  ControlButton,
  Background,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type Connection,
  type ReactFlowInstance,
  BackgroundVariant,
  ConnectionMode,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { RefreshCw, GitBranch, Link2, Link2Off, AlertCircle, Plus, Users, ChevronUp, ChevronDown, RotateCcw, Crosshair, Building2, Download, Monitor, Workflow, Lock, LockOpen } from 'lucide-react';
import { topologyApi, sitesApi, devicesApi } from '../services/api';
import { useSiteStore } from '../store/siteStore';
import { nodesWithinHops } from '../utils/topologyFocus';
import type { TopologyDevice, TopologyNode, HandLinkEnd } from '../types';
import clsx from 'clsx';
import { useThemeStore } from '../store/themeStore';
import { buildTopologyGraph, clientOffsetKey, endFor, type GraphEdge, type GraphNode as GraphNodeT, type LayoutDirection, type StpUpstream } from '../utils/topologyGraph';
import type { BridgeInfo } from '../utils/stpRoot';
import { spreadCurveEnds, type Rect, type Side } from '../utils/topologyGeometry';
import { downloadTopology, exportFileName, type ExportFormat } from '../utils/topologyExport';
import { portLabel, PORT_LABELS, type PortLabels } from '../utils/portLabel';
import { inLinksTable, neighborLabel } from '../utils/topologyLinks';
import { isTunnelLink } from '../utils/topologyPorts';
import { placeNew, makeRoom, estimatedSize } from '../utils/topologyPlace';
import { nodeTypes, statusColor, ViewOnlyContext } from '../components/topology/nodes';
import { useAuthStore } from '../store/authStore';
import TopoEdge, { CurveEndsContext, type TopoEdgeData } from '../components/topology/TopoEdge';
import EdgeMenu from '../components/topology/EdgeMenu';
import NodeEditor from '../components/topology/NodeEditor';
import NodeMonitorDialog from '../components/monitoring/NodeMonitorDialog';
import HandLinksTable from '../components/topology/HandLinksTable';
import HiddenLinksTable from '../components/topology/HiddenLinksTable';
import SpanningTreeCard from '../components/topology/SpanningTreeCard';
import NeighbourEditor from '../components/topology/NeighbourEditor';
import DisplaySettings from '../components/topology/DisplaySettings';
import { QuickMaintenanceControl } from '../components/layout/QuickMaintenance';

const edgeTypes = { topo: TopoEdge };
const SHOW_CLIENTS_KEY = 'topology.showClients';
/** Expanding every client chip asks first above this many clients (#644). */
const EXPAND_ALL_ASK = 300;
const SHOW_TUNNELS_KEY = 'topology.showTunnels';
const BY_VLAN_KEY = 'topology.clientsByVlan';
const LINKS_KEY = 'topology.links';
const CARDS_KEY = 'topology.cards';
const LOCKED_KEY = 'topology.locked';
const PORTS_KEY = 'topology.ports';
const DIRECTION_KEY = 'topology.direction';
const NEIGHBOURS_KEY = 'topology.neighbours';
/**
 * Past this many devices across several sites, the all-sites view asks for a
 * site first rather than draw everything at once (#305).
 */
const LARGE_MAP = 40;

type Anchors = Record<string, { sourceHandle: Side | null; targetHandle: Side | null }>;

/** How each kind of link is drawn, in its default color: the map and its legend (#682) both use these. */
interface LinkLook { stroke: string; strokeWidth: number; strokeDasharray?: string; strokeLinecap?: 'round'; animated?: boolean }
const LINK_LOOK = {
  discovered: { stroke: '#94a3b8', strokeWidth: 2 },
  hand: { stroke: '#8b5cf6', strokeWidth: 2, strokeDasharray: '6,3' },
  // React Flow's animated edge: dashes of 5 moving along the line.
  root: { stroke: '#3b82f6', strokeWidth: 2, animated: true },
  designated: { stroke: '#22c55e', strokeWidth: 2 },
  // Blocked by spanning tree, and down links too.
  blocked: { stroke: '#ef4444', strokeWidth: 2, strokeDasharray: '6,3' },
  internet: { stroke: '#0ea5e9', strokeWidth: 2 },
  tunnel: { stroke: '#94a3b8', strokeWidth: 2, strokeDasharray: '2,4', strokeLinecap: 'round' },
  client: { stroke: '#7dd3fc', strokeWidth: 1 },
} satisfies Record<string, LinkLook>;
const line = ({ animated: _animated, ...style }: LinkLook) => style;

/** A legend entry: a short line drawn the way the map draws that kind of link. */
function LegendLine({ look, title, children }: { look: LinkLook; title?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5" title={title}>
      <svg width={24} height={8} aria-hidden className="shrink-0">
        <line x1={1} y1={4} x2={23} y2={4} stroke={look.stroke} strokeWidth={look.strokeWidth}
          strokeDasharray={look.animated ? '5' : look.strokeDasharray} strokeLinecap={look.strokeLinecap}
          style={look.animated ? { animation: 'dashdraw 0.5s linear infinite' } : undefined} />
      </svg>
      <span>{children}</span>
    </div>
  );
}

/** React Flow edge for a graph edge: the color says what kind of link it is. */
function toFlowEdge(e: GraphEdge, anchors: Anchors, colors: Record<string, string>, onDelete: (e: GraphEdge) => void, canWrite: boolean, curved: boolean, ports: PortLabels, connectMode = false): Edge {
  const sides = anchors[e.id];
  // A color chosen for this link (#260) wins over the one its kind gives it,
  // but not over down or blocked: those stay red until the link is healthy (#403).
  const custom = colors[e.id] && !e.down && e.role !== 'blocked' ? { stroke: colors[e.id] } : {};
  const data: TopoEdgeData = { label: e.label, parallel: e.parallel, sourceSide: sides?.sourceHandle ?? null, targetSide: sides?.targetHandle ?? null, curved, folded: e.folded };
  if (e.kind === 'hand') {
    return {
      id: e.id, source: e.source, target: e.target, type: 'topo',
      // The × only in Connect Mode (#663), so moving around the map can't remove one by accident;
      // a click's Remove and the table below still work, each asking first.
      data: { ...data, hand: true, onDelete: canWrite && connectMode && e.deleteId != null ? () => onDelete(e) : undefined },
      style: { ...line(LINK_LOOK.hand), ...custom },
    };
  }
  // A gateway's WAN, up to the internet: sky blue, red and dashed while every WAN is down.
  if (e.kind === 'internet') {
    return {
      id: e.id, source: e.source, target: e.target, type: 'topo',
      data: { ...data, label: e.down ? `${e.label ? `${e.label} ` : ''}[down]` : e.label, fullLabel: e.label ? `WAN: ${e.label}` : 'WAN' },
      style: e.down ? line(LINK_LOOK.blocked) : { ...line(LINK_LOOK.internet), ...custom },
    };
  }
  if (e.kind === 'client') {
    return { id: e.id, source: e.source, target: e.target, type: 'topo', data: { ...data, label: undefined }, style: line(LINK_LOOK.client) };
  }
  // A lost OSPF or IS-IS adjacency (#373, #564) is drawn like a blocked cable.
  const blockedLook = { stroke: LINK_LOOK.blocked.stroke, strokeDasharray: LINK_LOOK.blocked.strokeDasharray };
  const look = e.down ? blockedLook
    : e.role === 'root' ? { stroke: LINK_LOOK.root.stroke }
    : e.role === 'designated' ? { stroke: LINK_LOOK.designated.stroke }
      : e.role === 'blocked' ? blockedLook
        : { stroke: LINK_LOOK.discovered.stroke };
  // A tunnel isn't a cable: dotted (#367).
  const tunnel = e.logical === 'tunnel' ? { strokeDasharray: LINK_LOOK.tunnel.strokeDasharray, strokeLinecap: LINK_LOOK.tunnel.strokeLinecap } : {};
  // Port names as chosen under Display (#367), the full ones on hover.
  const blocked = e.role === 'blocked' ? ' [blocked]' : e.down ? ' [down]' : '';
  const shown = e.label ? portLabel(e.label, ports, e.bonds) : undefined;
  return {
    id: e.id, source: e.source, target: e.target, type: 'topo',
    data: {
      ...data,
      label: shown ? `${shown}${blocked}` : (blocked ? blocked.trim().slice(1, -1) : undefined),
      fullLabel: e.label ? `${e.label}${blocked}${e.ospf ? ` (${e.ospf})` : ''}` : undefined,
    },
    // A root cable flows from the root port up to its designated bridge,
    // whichever end discovery happened to report first.
    className: e.rootPortAt === 'target' ? 'topology-edge flow-reverse' : 'topology-edge',
    style: { strokeWidth: 2, ...look, ...tunnel, ...custom },
    animated: e.role === 'root',
  };
}

export default function TopologyPage() {
  const theme = useThemeStore((s) => s.theme);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Discover, links, nodes and the arrangement need write access on the server (U10).
  const canWrite = useCanWrite();
  // A topology viewer (D85): the map, names and status, nothing to open or change.
  const viewOnly = useAuthStore((s) => !!s.user?.topologyOnly);
  const [connectMode, setConnectMode] = useState(false);
  const [showClientsChosen, setShowClients] = useState(() => {
    try { return localStorage.getItem(SHOW_CLIENTS_KEY) === '1'; } catch { return false; }
  });
  const showClients = showClientsChosen && !viewOnly;
  // Tunnel links (#627), on unless turned off in this browser.
  const [showTunnels, setShowTunnels] = useState(() => {
    try { return localStorage.getItem(SHOW_TUNNELS_KEY) !== '0'; } catch { return true; }
  });
  const toggleTunnels = () => {
    const next = !showTunnels;
    setShowTunnels(next);
    try { localStorage.setItem(SHOW_TUNNELS_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Open client chips into one chip per VLAN first (#296), remembered in this browser.
  const [byVlan, setByVlan] = useState(() => { try { return localStorage.getItem(BY_VLAN_KEY) === '1'; } catch { return false; } });
  const toggleByVlan = () => {
    const next = !byVlan;
    setByVlan(next);
    try { localStorage.setItem(BY_VLAN_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };
  // Curved links by default, straight if preferred (#367), remembered in this browser.
  const [curved, setCurved] = useState(() => { try { return localStorage.getItem(LINKS_KEY) !== 'straight'; } catch { return true; } });
  const chooseLinks = (value: string) => {
    setCurved(value === 'curved');
    try { localStorage.setItem(LINKS_KEY, value); } catch { /* private mode */ }
  };
  // Locked: nothing on the map moves, so scrolling the page past it or a stray
  // drag can't zoom or shift it. Clicks still open things, and the zoom and
  // fit buttons still work. Remembered in this browser.
  const [locked, setLocked] = useState(() => { try { return localStorage.getItem(LOCKED_KEY) === '1'; } catch { return false; } });
  const toggleLocked = () => {
    const next = !locked;
    setLocked(next);
    try { localStorage.setItem(LOCKED_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };
  // Detailed cards, or compact icon tiles (#367), remembered in this browser.
  const [compact, setCompact] = useState(() => { try { return localStorage.getItem(CARDS_KEY) === 'compact'; } catch { return false; } });
  const chooseCards = (value: string) => {
    setCompact(value === 'compact');
    try { localStorage.setItem(CARDS_KEY, value); } catch { /* private mode */ }
  };
  // Port labels on links (#367): short with the bond by default, remembered in this browser.
  const [ports, setPorts] = useState<PortLabels>(() => {
    try { const v = localStorage.getItem(PORTS_KEY) as PortLabels | null; return v && PORT_LABELS.includes(v) ? v : 'bond'; } catch { return 'bond'; }
  });
  const choosePorts = (value: string) => {
    if (!PORT_LABELS.includes(value as PortLabels)) return;
    setPorts(value as PortLabels);
    try { localStorage.setItem(PORTS_KEY, value); } catch { /* private mode */ }
  };
  // Every discovered neighbour, or network gear only, remembered in this browser.
  const [gearOnly, setGearOnly] = useState(() => { try { return localStorage.getItem(NEIGHBOURS_KEY) === 'gear'; } catch { return false; } });
  const chooseNeighbours = (value: string) => {
    setGearOnly(value === 'gear');
    try { localStorage.setItem(NEIGHBOURS_KEY, value === 'gear' ? 'gear' : 'all'); } catch { /* private mode */ }
  };
  const [hover, setHover] = useState<string | null>(null);
  const [editing, setEditing] = useState<TopologyNode | 'new' | null>(null);
  const [watching, setWatching] = useState<TopologyNode | null>(null);
  const [linkError, setLinkError] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; edgeId: string } | null>(null);
  const [anchorEdits, setAnchorEdits] = useState<Anchors>({});
  /** Client chip and card offsets saved since the map was fetched, so a chip reopened at once has them (#644). */
  const [offsetEdits, setOffsetEdits] = useState<Record<string, { x: number; y: number }>>({});
  const rf = useRef<ReactFlowInstance | null>(null);
  // Export the map as an image (#367).
  const mapRef = useRef<HTMLDivElement>(null);
  // Printed (#630), the whole map is fitted to the paper: settled in
  // beforeprint, since nothing runs while the browser lays the page out, and
  // put back as it was afterwards.
  const { printing } = usePrinting();
  const screenViewport = useRef<Viewport | null>(null);
  useEffect(() => {
    const before = () => {
      const inst = rf.current;
      if (!inst) return;
      screenViewport.current = inst.getViewport();
      const bounds = inst.getNodesBounds(inst.getNodes());
      flushSync(() => inst.setViewport(getViewportForBounds(bounds, PRINT_PAGE_PX, PRINT_MAP_HEIGHT, 0.05, 1.5, '1.9%')));
    };
    const after = () => {
      if (screenViewport.current) rf.current?.setViewport(screenViewport.current);
      screenViewport.current = null;
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  /** Set by Reset layout: the next placement uses the automatic positions, then refits. */
  const resetting = useRef(false);
  // Which way the automatic layout grows, remembered in this browser. Changing
  // it lays out again every card not arranged by hand.
  const [direction, setDirection] = useState<LayoutDirection>(() => {
    try { return localStorage.getItem(DIRECTION_KEY) === 'right' ? 'right' : 'down'; } catch { return 'down'; }
  });
  const chooseDirection = (value: string) => {
    const next: LayoutDirection = value === 'right' ? 'right' : 'down';
    if (next === direction) return;
    resetting.current = true;
    setDirection(next);
    try { localStorage.setItem(DIRECTION_KEY, next); } catch { /* private mode */ }
  };
  /** Client cards moved by hand; others follow their chip and aren't saved. */
  const movedClients = useRef(new Set<string>());
  /** Client chips and cards whose place saved the old way, on the map, was removed (#644). */
  const forgotten = useRef(new Set<string>());

  // One device's view (#305): ?device=ID, that device and what's within ?hops= of it.
  const [params, setParams] = useSearchParams();
  const focus = params.get('device');
  const hops = Math.min(3, Math.max(1, Number(params.get('hops')) || 1));
  const setHops = (h: number) => setParams((p) => { const n = new URLSearchParams(p); n.set('hops', String(h)); return n; }, { replace: true });
  const { data: focusDevice, isError: focusMissing } = useQuery({
    queryKey: ['device', Number(focus)],
    queryFn: () => devicesApi.get(Number(focus)).then((r) => r.data),
    enabled: !!focus,
  });

  // A large fleet picks a site before anything is drawn (#305).
  const { currentSiteId, setCurrentSite, currentGroupId } = useSiteStore();
  const { data: sites, isFetched: sitesFetched } = useQuery({
    queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 300_000,
  });
  const [drawAll, setDrawAll] = useState(false);
  // With a group chosen (#306), its sites.
  const scopeSites = (sites ?? []).filter((s) => currentGroupId == null || s.group_id === currentGroupId);
  const fleetSize = scopeSites.reduce((n, s) => n + (s.device_count ?? 0), 0);
  const pickSite = !focus && currentSiteId == null && scopeSites.length > 1 && fleetSize > LARGE_MAP && !drawAll;
  // From the all-sites view, a device's view needs only its own site.
  const siteOverride = focus && currentSiteId == null && currentGroupId == null ? focusDevice?.site_id ?? null : null;

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['topology', showClients, siteOverride],
    queryFn: () => topologyApi.get(showClients, siteOverride).then((r) => r.data),
    enabled: sitesFetched && !pickSite && (!focus || !!focusDevice || focusMissing),
    // A wall screen has no live updates (D85): refresh status on a timer.
    // So does a map with monitored nodes on it (#708): their pings aren't among the live updates.
    refetchInterval: (q) => (viewOnly || q.state.data?.nodes?.some((n) => n.monitor) ? 30_000 : false),
  });
  const invalidate = useCallback(() => { void queryClient.invalidateQueries({ queryKey: ['topology'] }); }, [queryClient]);

  const anchors: Anchors = useMemo(() => ({ ...(data?.layout?.anchors ?? {}), ...anchorEdits }), [data, anchorEdits]);
  // Link colors (#260): saved ones, with edits made since the last load on top.
  const [colorEdits, setColorEdits] = useState<Record<string, string | null>>({});
  const colors = useMemo(() => {
    const merged: Record<string, string | null> = { ...(data?.layout?.colors ?? {}), ...colorEdits };
    return Object.fromEntries(Object.entries(merged).filter(([, c]) => !!c)) as Record<string, string>;
  }, [data, colorEdits]);
  const [editingNeighbour, setEditingNeighbour] = useState<{ id: string; name: string; discoveredName?: string; caps?: string; overrideKind?: string | null } | null>(null);

  const discoverMutation = useMutation({
    mutationFn: () => topologyApi.discover(),
    onSuccess: () => setTimeout(() => refetch(), 3000),
  });
  const deleteMutate = useMutation({
    mutationFn: (id: number) => topologyApi.deleteHandLink(id),
    onSuccess: invalidate,
  }).mutate;
  // A discovered link that isn't a real cable (discussion #85).
  const hideMutate = useMutation({
    mutationFn: ({ key, label }: { key: string; label: string }) => topologyApi.hideLink(key, label),
    onSuccess: invalidate,
  }).mutate;
  const showMutate = useMutation({
    mutationFn: (key: string) => topologyApi.showLink(key),
    onSuccess: invalidate,
  }).mutate;
  // Confirmed first: a hand-drawn link can't be rebuilt from discovery (U10).
  const onDeleteEdge = useCallback((e: GraphEdge) => {
    if (e.deleteId != null && window.confirm('Remove this hand-drawn link?')) deleteMutate(e.deleteId);
  }, [deleteMutate]);

  const graph = useMemo(() => {
    if (!data) return null;
    return buildTopologyGraph({
      devices: (data.devices as TopologyDevice[]) || [],
      externalNodes: data.externalNodes || [],
      internet: data.internet ?? [],
      snmp: data.snmp ?? [],
      unifiLinks: data.unifiLinks ?? [],
      switchTrunks: data.switchTrunks ?? [],
      links: showTunnels ? data.links || [] : (data.links || []).filter((l) => !isTunnelLink(l)),
      bridges: (data.bridges as BridgeInfo[]) || [],
      upstreams: (data.upstreams as StpUpstream[]) || [],
      stpDomains: data.stpDomains ?? [],
      waysUp: data.waysUp ?? [],
      nodes: data.nodes || [],
      handLinks: data.handLinks || [],
      clients: showClients ? data.clients ?? [] : null,
      expandedClients: expanded,
      groupClientsByVlan: byVlan,
      saved: { ...(data.layout?.positions ?? {}), ...offsetEdits },
      hidden: new Set((data.hiddenLinks ?? []).map((h) => h.key)),
      neighbourOverrides: data.neighbourOverrides ?? {},
      direction,
      networkGearOnly: gearOnly,
    });
  }, [data, showClients, showTunnels, expanded, byVlan, direction, gearOnly, offsetEdits]);

  // The device's view keeps what's within `hops` of it (#305).
  const view = useMemo(() => {
    if (!graph || !focus) return graph;
    const keep = nodesWithinHops(focus, graph.edges, hops);
    return {
      ...graph,
      nodes: graph.nodes.filter((n) => keep.has(n.id)),
      edges: graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
    };
  }, [graph, focus, hops]);
  const focusInMap = !focus || !!graph?.nodes.some((n) => n.id === focus);
  // Refit when the view changes what it shows.
  useEffect(() => {
    if (focus) setTimeout(() => rf.current?.fitView({ padding: '8.3%', duration: 300 }), 120);
  }, [focus, hops, view?.nodes.length]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const nodesRef = useRef<Node[]>([]);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  /** What each card hangs from, for saving a client's place by its chip (#644). */
  const parentOfRef = useRef(new Map<string, string>());
  useEffect(() => {
    parentOfRef.current = new Map((view?.nodes ?? []).filter((n) => n.parent).map((n) => [n.id, n.parent!]));
  }, [view]);

  // Cards already on screen keep where they are, whatever changed: a new link,
  // a new node or a refresh must not rearrange the map. Only new cards take the
  // position the graph gives them (next to what they hang from).
  useEffect(() => {
    if (!view) return;
    const fresh = resetting.current;
    setNodes((prev) => {
      const here = fresh ? new Map<string, { x: number; y: number }>() : new Map(prev.map((n) => [n.id, n.position]));
      const position = placeNew(view.nodes, here);
      // Cards that just appeared (an opened hosts or clients chip) get room:
      // cards already on screen in their way move aside (#522).
      const moves = (() => {
        if (fresh || prev.length === 0) return new Map<string, { x: number; y: number }>();
        const added = view.nodes.filter((n) => !here.has(n.id));
        if (added.length === 0) return new Map<string, { x: number; y: number }>();
        const byId = new Map(view.nodes.map((n) => [n.id, n]));
        const keep = new Set<string>();
        for (const n of added) {
          for (let p = n.parent, i = 0; p && i < 64; p = byId.get(p)?.parent, i++) keep.add(p);
        }
        const existing = new Map(prev.filter((n) => byId.has(n.id)).map((n) => {
          const size = n.measured?.width && n.measured?.height ? { w: n.measured.width, h: n.measured.height } : estimatedSize(n.type ?? '');
          return [n.id, { ...n.position, ...size }];
        }));
        // Room is made for each opened chip's cards in turn (#644): several
        // opened at once, all over the map, would otherwise be one band as
        // wide as the map, and every card in it moved aside.
        const groups = new Map<string, GraphNodeT[]>();
        for (const n of added) {
          let top = n.id;
          for (let p = n.parent, i = 0; p && !here.has(p) && i < 64; p = byId.get(p)?.parent, i++) top = p;
          const anchor = byId.get(top)?.parent ?? top;
          if (!groups.has(anchor)) groups.set(anchor, []);
          groups.get(anchor)!.push(n);
        }
        const total = new Map<string, { x: number; y: number }>();
        for (const group of groups.values()) {
          const placedHere = group.map((n) => [n.id, { ...position(n.id), ...estimatedSize(n.kind) }] as const);
          const moves = makeRoom(placedHere.map(([, r]) => r), existing, keep);
          for (const [id, m] of moves) {
            const t = total.get(id) ?? { x: 0, y: 0 };
            total.set(id, { x: t.x + m.x, y: t.y + m.y });
            const r = existing.get(id);
            if (r) existing.set(id, { ...r, x: r.x + m.x, y: r.y + m.y });
          }
          // Cards placed for this chip are in the way of the next one's.
          for (const [id, r] of placedHere) existing.set(id, r);
        }
        return total;
      })();
      return view.nodes.map((n) => {
        const at = position(n.id);
        const move = moves.get(n.id);
        return {
          id: n.id, type: n.kind,
          position: move ? { x: at.x + move.x, y: at.y + move.y } : at,
          data: { ...n.data, compact, connectMode: connectMode && (n.kind === 'device' || n.kind === 'manual' || n.kind === 'external') },
        };
      });
    });
    if (fresh) {
      resetting.current = false;
      setTimeout(() => rf.current?.fitView({ padding: '5.4%', duration: 300 }), 80);
    }
  }, [view, connectMode, compact, setNodes]);

  useEffect(() => {
    if (!view) return;
    setEdges(view.edges.map((e) => toFlowEdge(e, anchors, colors, onDeleteEdge, canWrite, curved, ports, connectMode)));
  }, [view, anchors, colors, onDeleteEdge, canWrite, curved, ports, connectMode, setEdges]);

  // Curved links leaving one side of a card are spread along it, in the order
  // of where they go, so their lines and labels separate (#367). Worked out
  // for the whole map, again as cards move. Sides chosen by hand keep theirs.
  const curveSlots = useMemo(() => {
    if (!curved) return null;
    const rects = new Map<string, Rect>();
    for (const n of nodes) {
      if (!n.measured?.width || !n.measured?.height) continue;
      rects.set(n.id, { x: n.position.x, y: n.position.y, w: n.measured.width, h: n.measured.height });
    }
    const free = edges.filter((e) => {
      const d = e.data as TopoEdgeData | undefined;
      return !d?.sourceSide && !d?.targetSide;
    });
    return spreadCurveEnds(rects, free);
  }, [curved, nodes, edges]);

  /**
   * Save where every card is, so the arrangement holds for everyone and after a
   * reload. Called on any edit, not only a drag: drawing a link or adding a
   * node is when an unsaved map would otherwise be laid out afresh.
   */
  const saveArrangement = useCallback(async () => {
    if (!canWrite) return;
    const positions: Record<string, { x: number; y: number }> = {};
    const at = new Map(nodesRef.current.map((n) => [n.id, n.position]));
    const oldClientKeys: string[] = [];
    for (const n of nodesRef.current) {
      // Hosts in an opened chip follow the chip (#367); their places aren't kept.
      if ((n.data as { inChip?: boolean }).inChip) continue;
      if (n.type === 'client' || n.type === 'clientGroup') {
        if (n.type === 'client' && !movedClients.current.has(n.id)) continue;
        // Kept as an offset from what it hangs from (#644), so it stays with its device.
        const from = at.get(parentOfRef.current.get(n.id) ?? '');
        if (!from) continue;
        positions[clientOffsetKey(n.id)] = { x: Math.round(n.position.x - from.x), y: Math.round(n.position.y - from.y) };
        if (!forgotten.current.has(n.id)) oldClientKeys.push(n.id);
        continue;
      }
      positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    }
    const offsets = Object.entries(positions).filter(([k]) => k.startsWith('crel-'));
    if (offsets.length) setOffsetEdits((o) => ({ ...o, ...Object.fromEntries(offsets) }));
    await topologyApi.saveLayout({ positions }).catch(() => { /* the map still works; it just isn't saved */ });
    // A place saved the old way, on the map rather than by the chip, goes.
    if (oldClientKeys.length) {
      await topologyApi.resetLayout(oldClientKeys, []).then(() => oldClientKeys.forEach((k) => forgotten.current.add(k))).catch(() => { /* tried again next save */ });
    }
  }, [canWrite]);

  // A device's or chip's open clients move with it when it's dragged (#644):
  // left behind, they ended up far from it.
  const followers = useRef(new Map<string, { from: { x: number; y: number }; lead: string }>());
  const dragFrom = useRef(new Map<string, { x: number; y: number }>());
  const onNodeDragStart = useCallback((_: unknown, _node: Node, dragged: Node[]) => {
    const kids = new Map<string, string[]>();
    for (const [id, p] of parentOfRef.current) {
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p)!.push(id);
    }
    const byId = new Map(nodesRef.current.map((n) => [n.id, n]));
    const follows = (n: Node | undefined) => !!n && (n.type === 'client' || n.type === 'clientGroup' || !!(n.data as { inChip?: boolean }).inChip);
    const moving = new Set(dragged.map((d) => d.id));
    followers.current = new Map();
    dragFrom.current = new Map(dragged.map((d) => [d.id, { ...d.position }]));
    for (const d of dragged) {
      const roots = d.type === 'clientGroup' ? [d.id] : [`clients-${d.id}`, `hosts-${d.id}`].filter((id) => byId.has(id));
      const stack = d.type === 'clientGroup' ? [...(kids.get(d.id) ?? [])] : roots;
      while (stack.length) {
        const id = stack.pop()!;
        const n = byId.get(id);
        if (!follows(n) || moving.has(id) || followers.current.has(id)) continue;
        followers.current.set(id, { from: { ...n!.position }, lead: d.id });
        stack.push(...(kids.get(id) ?? []));
      }
    }
  }, []);
  const onNodeDrag = useCallback((_: unknown, _node: Node, dragged: Node[]) => {
    if (!followers.current.size) return;
    const delta = new Map(dragged.map((d) => {
      const from = dragFrom.current.get(d.id) ?? d.position;
      return [d.id, { x: d.position.x - from.x, y: d.position.y - from.y }];
    }));
    setNodes((prev) => prev.map((n) => {
      const f = followers.current.get(n.id);
      const dd = f ? delta.get(f.lead) : undefined;
      return f && dd ? { ...n, position: { x: f.from.x + dd.x, y: f.from.y + dd.y } } : n;
    }));
  }, [setNodes]);

  const onNodeDragStop = useCallback((_: unknown, _node: Node, moved: Node[]) => {
    for (const n of moved) if (n.type === 'client') movedClients.current.add(n.id);
    followers.current = new Map();
    void saveArrangement();
  }, [saveArrangement]);

  const linkMutation = useMutation({
    mutationFn: async (c: { a: HandLinkEnd; b: HandLinkEnd }) => {
      await saveArrangement();
      return topologyApi.createHandLink(c.a, c.b);
    },
    onSuccess: () => { setLinkError(''); invalidate(); },
    onError: (e: unknown) => setLinkError((e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Couldn’t connect them'),
  });

  const setColor = useCallback((edgeId: string, color: string | null) => {
    setColorEdits((c) => ({ ...c, [edgeId]: color }));
    void topologyApi.saveLayout({ colors: { [edgeId]: color } });
  }, []);
  const saveHandLink = useCallback((id: number, v: { aPort: string; bPort: string; label: string }) => {
    void topologyApi.updateHandLink(id, { a_port: v.aPort, b_port: v.bPort, label: v.label }).then(invalidate);
  }, [invalidate]);

  const setSides = useCallback((edgeId: string, source: Side | null, target: Side | null) => {
    setAnchorEdits((a) => ({ ...a, [edgeId]: { sourceHandle: source, targetHandle: target } }));
    void topologyApi.saveLayout({ anchors: { [edgeId]: source || target ? { sourceHandle: source, targetHandle: target } : null } });
  }, []);

  /** The saved places of what's in view: each card, and each client chip's and card's offset (#644). */
  const layoutKeysInView = () => nodesRef.current.flatMap((n) =>
    (n.type === 'client' || n.type === 'clientGroup' ? [n.id, clientOffsetKey(n.id)] : [n.id]));

  // Arrange: the cards only. The sides links were told to attach at, and their
  // colors, stay; Reset layout forgets those too.
  const arrangeCards = useCallback(async () => {
    if (!window.confirm('Arrange the map automatically? Where cards were moved to is forgotten for everything in view, for everyone. The sides links attach to are kept.')) return;
    await topologyApi.resetLayout(layoutKeysInView(), []);
    movedClients.current.clear();
    setOffsetEdits({});
    resetting.current = true;
    invalidate();
  }, [invalidate]);

  const resetLayout = useCallback(async () => {
    if (!window.confirm('Lay the map out automatically again? Where cards were moved to, and which sides links attach to, is forgotten for everything in view.')) return;
    await topologyApi.resetLayout(layoutKeysInView(), edges.map((e) => e.id));
    movedClients.current.clear();
    setOffsetEdits({});
    setAnchorEdits(Object.fromEntries(edges.map((e) => [e.id, { sourceHandle: null, targetHandle: null }])));
    resetting.current = true;
    invalidate();
  }, [edges, invalidate]);

  // Hovering a node lights up its connections and dims the rest of the map.
  const lit = useMemo(() => {
    if (!hover) return null;
    const ids = new Set([hover]);
    const edgeIds = new Set<string>();
    for (const e of edges) if (e.source === hover || e.target === hover) { ids.add(e.source); ids.add(e.target); edgeIds.add(e.id); }
    return { ids, edgeIds };
  }, [hover, edges]);
  const shownNodes = lit ? nodes.map((n) => ({ ...n, style: { ...n.style, opacity: lit.ids.has(n.id) ? 1 : 0.3 } })) : nodes;
  const shownEdges = lit ? edges.map((e) => ({ ...e, style: { ...e.style, opacity: lit.edgeIds.has(e.id) ? 1 : 0.12 } })) : edges;

  const nameOfNode = useCallback((id: string) => String(graph?.nodes.find((n) => n.id === id)?.data.name ?? id), [graph]);

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    const a = endFor(c.source, nameOfNode(c.source));
    const b = endFor(c.target, nameOfNode(c.target));
    if (!a || !b) return;
    linkMutation.mutate({ a, b });
  }, [linkMutation, nameOfNode]);

  // Clicking a link opens its menu: where it attaches, and removing a hand-drawn one.
  const onEdgeClick = useCallback((ev: React.MouseEvent, edge: Edge) => {
    if (viewOnly) return;
    setMenu({ x: ev.clientX, y: ev.clientY, edgeId: edge.id });
  }, [viewOnly]);
  const menuEdge = menu ? graph?.edges.find((e) => e.id === menu.edgeId) : undefined;

  const onNodeClick = useCallback((_: unknown, n: Node) => {
    if (connectMode || viewOnly) return;
    if (n.type === 'clientGroup') {
      const dev = String((n.data as { deviceId: string }).deviceId);
      setExpanded((s) => { const next = new Set(s); if (next.has(dev)) next.delete(dev); else next.add(dev); return next; });
    } else if (n.type === 'client') {
      navigate(`/clients/${encodeURIComponent((n.data as { mac: string }).mac)}`);
    } else if (n.type === 'external' && canWrite) {
      setEditingNeighbour(n.data as unknown as { id: string; name: string; discoveredName?: string; caps?: string; overrideKind?: string | null } & { id: string });
    } else if (n.type === 'manual') {
      const node = (data?.nodes || []).find((x) => `node-${x.id}` === n.id);
      if (node && canWrite) setEditing(node);
      // Nothing to edit for a viewer, but a monitored node has its history (#708).
      else if (node?.monitor) setWatching(node);
    }
  }, [connectMode, viewOnly, navigate, canWrite, data, setEditingNeighbour]);

  // Double-click opens a device's page; a single click is for arranging.
  const onNodeDoubleClick = useCallback((_: unknown, n: Node) => {
    if (viewOnly) return;
    if (n.type === 'device') navigate(`/devices/${n.id}`);
    // An SNMP device (#607), or the internet above a gateway: its device page.
    else if (n.type === 'internet') {
      const { sourceId, unifiId } = n.data as { sourceId?: number; unifiId?: number };
      navigate(unifiId ? `/unifi-devices/${unifiId}` : sourceId ? `/snmp-devices/${sourceId}` : '/devices?type=GW');
    } else if (n.type === 'external' && (n.data as { snmp?: unknown }).snmp) {
      // A UniFi device's page (1.2) has the most; one read only over SNMP, its SNMP page.
      const { sourceId, unifiId } = (n.data as { snmp: { sourceId?: number; unifiId?: number } }).snmp;
      if (unifiId) navigate(`/unifi-devices/${unifiId}`);
      else if (sourceId) navigate(`/snmp-devices/${sourceId}`);
    }
  }, [navigate, viewOnly]);

  const exportMap = async (format: ExportFormat) => {
    setExportOpen(false);
    setExportError('');
    const viewport = mapRef.current?.querySelector<HTMLElement>('.react-flow__viewport');
    const flow = rf.current;
    if (!viewport || !flow) return;
    const shown = flow.getNodes().filter((n) => !n.hidden);
    if (!shown.length) return;
    const scope = focusDevice?.name
      ?? (currentSiteId != null ? sites?.find((s) => s.id === currentSiteId)?.name : undefined)
      ?? 'all-sites';
    setExporting(true);
    try {
      await downloadTopology(viewport, flow.getNodesBounds(shown), format, exportFileName(scope, new Date(), format));
    } catch (e) {
      setExportError(`The map couldn't be exported: ${(e as Error).message || 'unknown error'}`);
    } finally {
      setExporting(false);
    }
  };

  // Every client chip open at once (#644).
  const expandAll = () => {
    const chips = graph?.clientChips ?? [];
    const count = graph?.clientCount ?? 0;
    if (count > EXPAND_ALL_ASK && !window.confirm(`Show all ${count} clients on the map? A map this full can be slow to move around.`)) return;
    setExpanded(new Set(chips));
  };

  const toggleClients = () => {
    const next = !showClients;
    setShowClients(next);
    setExpanded(new Set());
    try { localStorage.setItem(SHOW_CLIENTS_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };

  if (pickSite) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">Network Topology</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
            {fleetSize} devices in {scopeSites.length} sites. Choose a site to map, or open a device&apos;s own view from its page.
          </p>
        </div>
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {[...scopeSites].sort((a, b) => a.name.localeCompare(b.name)).map((s) => (
            <button key={s.id} onClick={() => setCurrentSite(s.id)} className="card p-4 text-left hover:ring-2 transition-shadow" style={{ ['--tw-ring-color' as string]: 'var(--accent)' }}>
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--ink-3)' }} />
                <span className="font-medium truncate" style={{ color: 'var(--ink)' }}>{s.name}</span>
              </div>
              <div className="mono text-[11px] mt-1" style={{ color: 'var(--ink-3)' }}>
                {s.device_count} device{s.device_count === 1 ? '' : 's'}
                {s.device_count - s.online_count > 0 && <span style={{ color: 'var(--bad)' }}> · {s.device_count - s.online_count} offline</span>}
              </div>
            </button>
          ))}
        </div>
        <button onClick={() => setDrawAll(true)} className="text-sm underline" style={{ color: 'var(--ink-3)' }}>
          Draw all {fleetSize} devices anyway
        </button>
      </div>
    );
  }

  if (isLoading || !data) {
    return <div className="flex items-center justify-center h-96 text-gray-400">Loading topology…</div>;
  }

  const hasData = (data?.devices?.length ?? 0) > 0;
  const links = data?.links ?? [];
  const hasStp = links.some((l) => l.stp_role);
  // In a device's view, only the links on its part of the map.
  const inView = focus && view ? new Set(view.nodes.map((n) => n.id)) : null;
  const discovered = links.filter((l) => inLinksTable(l)
    && (!inView || inView.has(String(l.from_device_id)) || (l.to_device_id != null && inView.has(String(l.to_device_id)))));

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white shrink-0 whitespace-nowrap">Network Topology</h1>
        {/* Wraps onto a second line rather than running off the page. */}
        <div className="flex flex-wrap items-center gap-3 min-w-0 sm:justify-end print:hidden">
          {!viewOnly && <button
            onClick={toggleClients}
            className={clsx('flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors',
              showClients ? 'bg-sky-600 text-white border-sky-700 hover:bg-sky-500'
                : 'border-gray-300 dark:border-slate-600 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700/40')}
            title="Show client devices under the switch port or access point they connect through"
          >
            <Users className="w-4 h-4" />{showClients ? 'Hide clients' : 'Show clients'}
          </button>}
          <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-slate-300"
            title="Show tunnels between your devices (IPsec, WireGuard, EoIP, GRE), drawn dotted">
            <input type="checkbox" checked={showTunnels} onChange={toggleTunnels} /> Tunnels
          </label>
          {showClients && (
            <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-slate-300" title="Open a device's clients into one group per VLAN first">
              <input type="checkbox" checked={byVlan} onChange={toggleByVlan} /> By VLAN
            </label>
          )}
          {showClients && !!graph?.clientChips?.length && graph.clientChips.some((c) => !expanded.has(c)) && (
            <button className="text-sm text-sky-700 dark:text-sky-300 hover:underline flex items-center gap-1" onClick={expandAll}
              title="Open every device's clients on the map">
              <ChevronDown className="w-3.5 h-3.5" />Expand clients
            </button>
          )}
          {showClients && expanded.size > 0 && (
            <button className="text-sm text-sky-700 dark:text-sky-300 hover:underline flex items-center gap-1" onClick={() => setExpanded(new Set())}>
              <ChevronUp className="w-3.5 h-3.5" />Collapse clients
            </button>
          )}
          <DisplaySettings compact={compact} curved={curved} ports={ports} direction={direction}
            neighbours={gearOnly ? 'gear' : 'all'} hiddenNeighbours={graph?.hiddenNeighbours ?? 0}
            onCards={chooseCards} onLinks={chooseLinks} onPorts={choosePorts} onDirection={chooseDirection} onNeighbours={chooseNeighbours} />
          <div className="relative">
            <button className="btn-secondary flex items-center gap-2" onClick={() => setExportOpen((v) => !v)} disabled={exporting || !hasData}
              title="Save the whole map, as it's shown now, as an image">
              <Download className="w-4 h-4" />{exporting ? 'Exporting…' : 'Export'}
            </button>
            {exportOpen && (
              <div className="absolute right-0 mt-1 z-20 w-60 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 shadow-lg py-1 text-sm"
                onMouseLeave={() => setExportOpen(false)}>
                <button className="w-full text-left px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-slate-700" onClick={() => void exportMap('png')}>
                  <div className="text-gray-800 dark:text-slate-100">PNG image</div>
                  <div className="text-xs text-gray-500 dark:text-slate-400">For documents, tickets and chat</div>
                </button>
                <button className="w-full text-left px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-slate-700" onClick={() => void exportMap('svg')}>
                  <div className="text-gray-800 dark:text-slate-100">SVG</div>
                  <div className="text-xs text-gray-500 dark:text-slate-400">Scales in a browser; drawing tools such as Visio can&apos;t edit it</div>
                </button>
              </div>
            )}
          </div>
          {canWrite && <>
            {/* Before a reboot or a change, where people are looking (D589). */}
            <QuickMaintenanceControl menu />
            <button onClick={() => { void saveArrangement(); setEditing('new'); }} className="btn-secondary flex items-center gap-2" title="Add something the manager doesn't manage: ISP modem, server, unmanaged switch">
              <Plus className="w-4 h-4" />Add node
            </button>
            <button
              // Drawing a link needs dragging: starting it unlocks the map.
              onClick={() => { if (!connectMode && locked) toggleLocked(); setConnectMode((v) => !v); }}
              className={clsx(
                'flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors',
                connectMode
                  ? 'bg-purple-600 text-white border-purple-700 hover:bg-purple-500'
                  : 'border-gray-300 dark:border-slate-600 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700/40'
              )}
              title={connectMode ? 'Exit connect mode' : 'Draw links between devices and your own nodes'}
            >
              {connectMode ? <Link2Off className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}
              {connectMode ? 'Exit Connect Mode' : 'Connect Mode'}
            </button>
            <button
              onClick={() => discoverMutation.mutate()}
              disabled={discoverMutation.isPending}
              className="btn-secondary flex items-center gap-2"
            >
              <RefreshCw className={clsx('w-4 h-4', discoverMutation.isPending && 'animate-spin')} />
              Discover
            </button>
            <button onClick={arrangeCards} className="text-sm text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-white flex items-center gap-1"
              title="Lay the cards out automatically again, each under its uplink. The sides links attach to are kept">
              <Workflow className="w-3.5 h-3.5" />Arrange
            </button>
            <button onClick={resetLayout} className="text-sm text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-white flex items-center gap-1"
              title="Forget where things were moved to and which sides links attach to, and lay the map out automatically again">
              <RotateCcw className="w-3.5 h-3.5" />Reset layout
            </button>
          </>}
        </div>
      </div>

      {focus && (
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg text-sm" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--ink-2)' }}>
          <Crosshair className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--accent)' }} />
          {focusInMap ? (
            <span>
              <Link to={`/devices/${focus}`} className="font-medium underline">{focusDevice?.name ?? 'This device'}</Link>
              {' '}and what&apos;s within
            </span>
          ) : (
            <span>{focusMissing ? 'That device isn’t in view.' : `${focusDevice?.name ?? 'This device'} isn’t on the map yet.`}</span>
          )}
          {focusInMap && (
            <span className="inline-flex rounded-md overflow-hidden" style={{ border: '1px solid var(--line)' }}>
              {[1, 2, 3].map((h) => (
                <button key={h} onClick={() => setHops(h)} className="px-2 py-0.5 text-xs"
                  style={{ background: h === hops ? 'var(--surface-3)' : 'transparent', fontWeight: h === hops ? 600 : 400 }}>
                  {h} hop{h > 1 ? 's' : ''}
                </button>
              ))}
            </span>
          )}
          <button onClick={() => setParams({}, { replace: false })} className="ml-auto text-xs underline" style={{ color: 'var(--ink-3)' }}>
            Whole map
          </button>
        </div>
      )}

      {connectMode && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 text-sm text-purple-700 dark:text-purple-300">
          <Link2 className="w-4 h-4 flex-shrink-0" />
          Drag from any blue handle to another node to draw a link: devices, your own nodes and neighbours discovery found can all be linked.
          Click any link to choose which side of each card it attaches to, or to remove a hand-drawn one.
          {linkError && <span className="ml-auto text-red-600 dark:text-red-400">{linkError}</span>}
        </div>
      )}

      {graph && graph.orphanCount > 0 && !connectMode && !focus && !viewOnly && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800 text-sm text-orange-700 dark:text-orange-300">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          {graph.orphanCount} device{graph.orphanCount !== 1 ? 's have' : ' has'} no discovered connections.
          Use <strong className="mx-1">Connect Mode</strong> to draw links, or run <strong className="mx-1">Discover</strong> to re-scan.
        </div>
      )}

      {!hasData ? (
        <div className="card p-16 flex flex-col items-center gap-4 text-center">
          <GitBranch className="w-16 h-16 text-gray-300 dark:text-slate-600" />
          <div>
            <p className="font-medium text-gray-700 dark:text-slate-300">No topology data yet</p>
            <p className="text-sm text-gray-400 dark:text-slate-500 mt-1">
              Add devices and click &quot;Discover&quot; to map your network via LLDP neighbors.
            </p>
          </div>
          <button onClick={() => discoverMutation.mutate()} disabled={discoverMutation.isPending} className="btn-primary flex items-center gap-2">
            <RefreshCw className={clsx('w-4 h-4', discoverMutation.isPending && 'animate-spin')} />
            Start Discovery
          </button>
        </div>
      ) : (
        <>
          {exportError && (
            <div className="text-sm text-red-600 dark:text-red-400 flex items-center gap-2"><AlertCircle className="w-4 h-4" />{exportError}</div>
          )}
          <div ref={mapRef} className="card overflow-hidden" style={{ height: printing ? PRINT_MAP_HEIGHT : 'max(520px, calc(100vh - 260px))' }}>
            <ViewOnlyContext.Provider value={viewOnly}>
            <CurveEndsContext.Provider value={curveSlots}>
              <ReactFlow
                nodes={shownNodes}
                edges={shownEdges}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={connectMode && canWrite && !locked ? onConnect : undefined}
                nodesConnectable={!locked}
                connectionMode={ConnectionMode.Loose}
                onEdgeClick={onEdgeClick}
                onNodeDragStart={onNodeDragStart}
                onNodeDrag={onNodeDrag}
                onNodeDragStop={onNodeDragStop}
                nodesDraggable={!viewOnly && !locked}
                panOnDrag={!locked}
                zoomOnScroll={!locked}
                zoomOnPinch={!locked}
                zoomOnDoubleClick={!locked}
                // Locked, the wheel scrolls the page instead of being kept by the map.
                preventScrolling={!locked}
                onPaneClick={() => setMenu(null)}
                onNodeClick={onNodeClick}
                onNodeDoubleClick={onNodeDoubleClick}
                onNodeMouseEnter={(_, n) => setHover(n.id)}
                onNodeMouseLeave={() => setHover(null)}
                onInit={(i) => { rf.current = i; }}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                fitView
                // React Flow 13 reads a bare number as pixels; these keep 12 and 20 %
                // of the old units (padding p is p / (2p + 2) of the view).
                fitViewOptions={{ padding: '5.4%', includeHiddenNodes: false }}
                minZoom={0.08}
                maxZoom={2.5}
                deleteKeyCode={null}
                // The map follows the app's theme, not the system's (React Flow 13 defaults to the system).
                forceColorMode={theme === 'dark' ? 'dark' : 'light'}
                className={clsx(
                  'topology-reactflow h-full min-h-[400px] bg-slate-50 dark:bg-slate-800',
                  connectMode && 'cursor-crosshair',
                  locked && 'select-none'
                )}
              >
                <Controls className="topology-controls !shadow-md" showInteractive={false}>
                  <ControlButton
                    onClick={toggleLocked}
                    title={locked ? 'Unlock the map' : 'Lock the map: no dragging or scroll zoom'}
                    aria-label={locked ? 'Unlock the map' : 'Lock the map'}
                    aria-pressed={locked}
                  >
                    {locked ? <Lock /> : <LockOpen />}
                  </ControlButton>
                </Controls>
                <MiniMap
                  className="!shadow-md"
                  pannable={!locked}
                  zoomable={!locked}
                  nodeColor={(n) => {
                    if (n.type === 'device') return statusColor[(n.data as unknown as TopologyDevice).status] || '#94a3b8';
                    if (n.type === 'manual') return '#8b5cf6';
                    if (n.type === 'client' || n.type === 'clientGroup') return '#7dd3fc';
                    return '#94a3b8';
                  }}
                />
                <Background variant={BackgroundVariant.Dots} color="#94a3b8" gap={20} />
              </ReactFlow>
            </CurveEndsContext.Provider>
            </ViewOnlyContext.Provider>
          </div>

          {/* Legend */}
          <div className="card px-4 py-3 flex flex-wrap gap-4 text-xs text-gray-500 dark:text-slate-400">
            {/* Each line drawn as the map draws it, in the default colors (#682). */}
            <LegendLine look={LINK_LOOK.discovered}>Discovered (LLDP/CDP/MNDP)</LegendLine>
            <LegendLine look={LINK_LOOK.hand}>Drawn by hand</LegendLine>
            {hasStp && (
              <>
                <LegendLine look={LINK_LOOK.root} title="The dashes move towards the root bridge">Root port (uplink, flowing to the root)</LegendLine>
                <LegendLine look={LINK_LOOK.designated}>Designated port</LegendLine>
                <LegendLine look={LINK_LOOK.blocked}>Blocked by spanning tree</LegendLine>
                <div className="flex items-center gap-1.5"><span className="text-amber-500 font-bold">★</span><span>Root bridge</span></div>
              </>
            )}
            {graph?.edges.some((e) => e.down) && (
              <LegendLine look={LINK_LOOK.blocked}>Down (OSPF or IS-IS adjacency lost, or every WAN down)</LegendLine>
            )}
            <div className="flex items-center gap-1.5"><div className="w-4 h-4 rounded border-dashed border border-gray-400" /><span>Seen by discovery, not managed</span></div>
            <div className="flex items-center gap-1.5"><div className="w-4 h-4 rounded border-dashed border border-violet-500" /><span>Your own node</span></div>
            {graph?.edges.some((e) => e.kind === 'internet') && (
              <LegendLine look={LINK_LOOK.internet}>Gateway WAN to the internet</LegendLine>
            )}
            {graph?.edges.some((e) => e.logical === 'tunnel') && (
              <LegendLine look={LINK_LOOK.tunnel}>Tunnel (IPsec, WireGuard, EoIP, GRE...)</LegendLine>
            )}
            {graph?.edges.some((e) => e.folded?.length) && (
              <div className="flex items-center gap-1.5"><span className="text-[9px] font-semibold px-1 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">+3</span><span>Also heard on VLANs or VRRP (hover for the list)</span></div>
            )}
            {graph?.nodes.some((n) => n.data.hosts) && (
              <div className="flex items-center gap-1.5"><Monitor className="w-3.5 h-3.5 text-slate-500" /><span>Computers that send LLDP (click to show each)</span></div>
            )}
            {showClients && <div className="flex items-center gap-1.5"><Users className="w-3.5 h-3.5 text-sky-500" /><span>Clients (click to show each)</span></div>}
            {showClients && <LegendLine look={LINK_LOOK.client}>Client link</LegendLine>}
            {Object.keys(colors).length > 0 && <span className="text-gray-400">A link given its own color keeps its line style</span>}
            {!viewOnly && <span className="ml-auto text-gray-400">{locked
              ? 'Map locked: unlock it with the lock at the bottom left to move or zoom · click a link to choose where it attaches · hover a device to light up its links'
              : 'Drag cards to arrange the map (saved for everyone) · click a link to choose where it attaches · hover a device to light up its links'}</span>}
          </div>
        </>
      )}

      {/* The spanning trees among the bridges in view, with priorities to set */}
      {data && !viewOnly && (
        <SpanningTreeCard devices={(data.devices as TopologyDevice[]) || []} bridges={(data.bridges as BridgeInfo[]) || []}
          domains={data.stpDomains ?? []} canWrite={canWrite} onChanged={invalidate} />
      )}

      {/* Links drawn by hand, removable from here as well as on the map */}
      {!viewOnly && (data?.hiddenLinks?.length ?? 0) > 0 && (
        <HiddenLinksTable links={data!.hiddenLinks!} canWrite={canWrite} onShow={(key) => showMutate(key)} />
      )}
      {!viewOnly && (data?.handLinks?.length ?? 0) > 0 && (
        <HandLinksTable links={data!.handLinks} graph={graph} canWrite={canWrite} onRemove={(id) => { if (window.confirm('Remove this hand-drawn link?')) deleteMutate(id); }} />
      )}

      {/* Discovered links table */}
      {!viewOnly && discovered.length > 0 && (
        <div className="card overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-slate-700">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Discovered Links ({discovered.length})</h3>
          </div>
          <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white dark:bg-slate-800">
                <tr className="border-b border-gray-100 dark:border-slate-700">
                  <th className="table-header px-4 py-2.5 text-left">From Device</th>
                  <th className="table-header px-4 py-2.5 text-left">Local Port</th>
                  <th className="table-header px-4 py-2.5 text-left">Remote Port</th>
                  <th className="table-header px-4 py-2.5 text-left">Neighbor</th>
                  <th className="table-header px-4 py-2.5 text-left">Neighbor IP</th>
                  <th className="table-header px-4 py-2.5 text-left">Protocol</th>
                  <th className="table-header px-4 py-2.5 text-left">STP Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {discovered.map((link) => (
                  <tr key={link.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{link.from_device_name || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-gray-500 dark:text-slate-400">{link.from_interface || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-gray-500 dark:text-slate-400">{link.to_interface || '—'}</td>
                    <td className="px-4 py-2.5 text-gray-700 dark:text-slate-300">
                      {neighborLabel(link)}
                      {link.host?.computer && link.host.name && <span className="ml-1.5 text-xs text-gray-500 dark:text-slate-400">Computer</span>}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-gray-500 dark:text-slate-400">{link.neighbor_address || link.host?.address || '—'}</td>
                    <td className="px-4 py-2.5 text-xs">
                      {link.link_type ? (
                        <span className={clsx('px-1.5 py-0.5 rounded font-medium uppercase',
                          link.link_type === 'lldp' && 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
                          link.link_type === 'cdp'  && 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
                          link.link_type === 'mndp' && 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
                          link.link_type === 'stp'  && 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300',
                          !['lldp','cdp','mndp','stp'].includes(link.link_type) && 'bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300',
                        )}>
                          {link.link_type}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      {link.stp_role ? (
                        <span className={clsx('px-1.5 py-0.5 rounded font-medium',
                          link.stp_role === 'root' && 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
                          link.stp_role === 'designated' && 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
                          (link.stp_role === 'alternate' || link.stp_role === 'backup') && 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
                        )}>
                          {link.stp_role}
                        </span>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {menu && menuEdge && (
        <EdgeMenu
          at={menu}
          title={`${nameOfNode(menuEdge.source)} ↔ ${nameOfNode(menuEdge.target)}`}
          ports={menuEdge.kind === 'discovered' ? menuEdge.label : undefined}
          sourceName={nameOfNode(menuEdge.source)}
          targetName={nameOfNode(menuEdge.target)}
          sourceSide={anchors[menuEdge.id]?.sourceHandle ?? null}
          targetSide={anchors[menuEdge.id]?.targetHandle ?? null}
          canWrite={canWrite}
          onSides={(src, dst) => setSides(menuEdge.id, src, dst)}
          onRemove={menuEdge.kind === 'hand' ? () => { setMenu(null); onDeleteEdge(menuEdge); } : undefined}
          color={colors[menuEdge.id] ?? null}
          onColor={(c) => setColor(menuEdge.id, c)}
          hand={menuEdge.kind === 'hand' ? (() => {
            const hl = (data?.handLinks ?? []).find((h) => h.id === menuEdge.deleteId);
            return { aPort: hl?.aPort ?? '', bPort: hl?.bPort ?? '', label: hl?.label ?? '' };
          })() : undefined}
          onSaveHand={menuEdge.kind === 'hand' && menuEdge.deleteId != null ? (v) => { setMenu(null); saveHandLink(menuEdge.deleteId!, v); } : undefined}
          onHide={menuEdge.kind === 'discovered' ? () => {
            setMenu(null);
            const label = `${nameOfNode(menuEdge.source)} ↔ ${nameOfNode(menuEdge.target)}${menuEdge.label ? ` (${menuEdge.label})` : ''}`;
            hideMutate({ key: menuEdge.id, label });
          } : undefined}
          onClose={() => setMenu(null)}
        />
      )}

      {editingNeighbour && (
        <NeighbourEditor neighbour={editingNeighbour} onClose={() => setEditingNeighbour(null)} onSaved={invalidate} />
      )}

      {editing && (
        <NodeEditor node={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={invalidate} />
      )}
      {watching && <NodeMonitorDialog node={watching} onClose={() => setWatching(null)} />}
    </div>
  );
}
