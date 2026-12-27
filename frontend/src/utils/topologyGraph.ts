/**
 * Builds the topology map from what /api/topology returns: which nodes exist,
 * how they hang together as trees, where each goes, and which edges to draw
 * (#115, #147). Pure: no React, no React Flow, so it can be tested; the page
 * turns the result into React Flow nodes and edges and owns all styling.
 */
import type {
  TopologyDevice, TopologyLink, ExternalTopologyNode, TopologyNode, HandLink, HandLinkEnd, TopologyClient, TopologyInternet, TopologySnmpDevice,
} from '../types';
import { resolveStpRoot, type BridgeInfo, type RootVerdict } from './stpRoot';
import { layoutForest, DEFAULT_LAYOUT, type LayoutOptions } from './topologyLayout';
import { portKind, linkKind, type PortKind } from './topologyPorts';
import { wayUpParents, pickTops, deviceTier, type WayUp } from './topologyTiers';
import { isNetworkGear } from './neighbourType';
import { ROLE_KIND } from './snmpDevices';

/** Upstream verdict as returned by /api/topology; resolved server-side. */
export interface StpUpstream {
  deviceId: number;
  bridgeName: string;
  upstreamDeviceId: number | null;
  confidence: 'resolved' | 'external-upstream' | 'is-root' | 'external-root' | 'ambiguous' | 'unknown';
  rootBridgeId: string | null;
  /** 'designated': spanning tree named the far end of the root port (exact, #260). */
  method?: 'designated' | 'cost';
  /** For an unmanaged upstream: its name if discovery saw it, and the discovered link to it. */
  upstreamName?: string | null;
  viaLinkId?: number | null;
}

/** One spanning-tree root seen across the fleet, named when it's unmanaged and discovery saw it (#260). */
export interface StpDomainInfo {
  rootBridgeId: string;
  ownerDeviceId: number | null;
  guessedName: string | null;
  defaultPriority: boolean;
  memberDeviceIds: number[];
}

export interface GraphInput {
  devices: TopologyDevice[];
  externalNodes: ExternalTopologyNode[];
  /** The internet above each SNMP gateway discovery put on the map: drawn as the top of its part. */
  internet?: TopologyInternet[];
  /** Neighbours that are SNMP or UniFi devices (#607, 1.2): named and iconed by their role, always shown. */
  snmp?: TopologySnmpDevice[];
  /** A UniFi device to the one it uplinks to, by node id, as its console says (1.2). */
  unifiLinks?: { source: string; target: string }[];
  /** Two SNMP switches cabled together, as spanning tree proves (#729): from the one nearer the root. */
  switchTrunks?: { source: string; target: string }[];
  links: TopologyLink[];
  bridges: BridgeInfo[];
  upstreams: StpUpstream[];
  stpDomains?: StpDomainInfo[];
  /** Each device's way up (#367): the tiered layout hangs devices under it. Without it, the spanning-tree root is on top. */
  waysUp?: WayUp[];
  nodes: TopologyNode[];
  /** Links drawn by hand, between any two things on the map. */
  handLinks: HandLink[];
  /** Client devices, or null when they are hidden. */
  clients: TopologyClient[] | null;
  /** Node ids (devices, or unmanaged neighbours) whose clients are shown one by one rather than as a count. */
  expandedClients: Set<string>;
  /** Open a device's clients into one group per VLAN first, rather than straight into clients (#296). */
  groupClientsByVlan?: boolean;
  /**
   * Positions someone arranged by hand, in pixels, by node id (#147). A client
   * chip's or client card's is kept as an offset from what it hangs from,
   * under `crel-<node id>` (#644), so it stays with its device wherever that goes.
   */
  saved?: Record<string, { x: number; y: number }>;
  /** Discovered links hidden by hand, by link id (discussion #85). Left out before layout. */
  hidden?: Set<string>;
  /** A name and type someone gave a neighbour discovery found, by its id (#260). */
  neighbourOverrides?: Record<string, { name: string | null; kind: string | null }>;
  /** Which way the automatic layout grows: down from the top (the default), or right from the left. */
  direction?: LayoutDirection;
  /**
   * Leave out discovered neighbours that aren't network gear: computers,
   * servers, phones and the like that speak LLDP. One linked by hand stays.
   */
  networkGearOnly?: boolean;
}

export type LayoutDirection = 'down' | 'right';

export type GraphNodeKind = 'device' | 'external' | 'manual' | 'clientGroup' | 'client' | 'internet';

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  x: number;
  y: number;
  /** What the node shows; shape depends on `kind`. */
  data: Record<string, unknown>;
  /** True when its position was arranged by hand and saved. */
  pinned?: boolean;
  /** What it hangs from in the layout, so a card shown later goes next to it where it is now. */
  parent?: string;
}

export type GraphEdgeKind = 'discovered' | 'hand' | 'client' | 'internet';

export interface GraphEdge {
  id: string;
  kind: GraphEdgeKind;
  source: string;
  target: string;
  /** Second and later cables between the same two nodes use the side handles. */
  parallel: number;
  label?: string;
  /** Spanning-tree role of a discovered cable, the more telling of its two ends. */
  role?: 'root' | 'designated' | 'blocked';
  /**
   * On a root cable, the end whose root port it is: the way up runs from there
   * to the other end, so the line's flow is drawn that way, towards the root.
   */
  rootPortAt?: 'source' | 'target';
  /** For deleting: the hand-drawn link's id. */
  deleteId?: number;
  /** Not a cable: heard on a VLAN, VRRP, bridge or bond interface, or over a tunnel (#367). */
  logical?: 'logical' | 'tunnel';
  /** Sightings of the same pair on logical ports, folded into this line (#367): their labels. */
  folded?: string[];
  /**
   * The bond each end of the label is in, by its own device's bond list, in
   * label order. LLDP names the far end's bond; this gives the near end's (#367).
   */
  bonds?: [string | undefined, string | undefined];
  /** From OSPF or IS-IS (#373, #564) or a tunnel's settings (#627), and it's down. */
  down?: boolean;
  /**
   * Found by a routing protocol rather than neighbour discovery: 'OSPF' (#373)
   * or 'IS-IS' (#564); or drawn from a tunnel's settings, by its kind:
   * 'IPsec', 'WireGuard', 'EoIP' (#627).
   */
  ospf?: string;
}

export interface GraphOutput {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Managed devices with no connection of any kind. */
  orphanCount: number;
  /** Discovered neighbours left out because they aren't network gear. */
  hiddenNeighbours?: number;
  /** Every client chip that can be opened, for opening them all at once (#644). */
  clientChips?: string[];
  /** How many clients opening them all would show. */
  clientCount?: number;
}

/**
 * Where a client chip's or client card's place is saved: an offset from what
 * it hangs from (#644), the device or the chip.
 */
export const clientOffsetKey = (nodeId: string) => `crel-${nodeId}`;
/**
 * A place saved on the map, before offsets, this far from what it hangs from
 * was left behind when that moved: laid out afresh instead.
 */
const MAX_OLD_OFFSET = 3000;

/** Pixel size of one layout slot and row. */
export const SLOT_W = 240;
export const ROW_H = 150;

/**
 * Left to right, a row of the tree is a column and its slots run down: a
 * column is a card's width and room for the port labels on the links between,
 * a slot a card's height.
 */
export const LR_COL_W = 340;
export const LR_SLOT_H = 150;
/** Room a card needs: two cards nearer than this overlap. */
const CARD_W = SLOT_W - 24;
const CARD_H = 110;
const LR_LAYOUT: LayoutOptions = { ...DEFAULT_LAYOUT, maxRow: 12, leafRow: 8, shelfGap: 0.3, aspect: 0.5, slotToRow: LR_SLOT_H / LR_COL_W };

export const nodeId = {
  device: (id: number) => String(id),
  manual: (id: number) => `node-${id}`,
  clientGroup: (deviceId: number | string) => `clients-${deviceId}`,
  client: (mac: string) => `client-${mac}`,
  /** The internet above a gateway neighbour. */
  internet: (extId: string) => `internet-${extId}`,
};

/** The map node an end of a hand-drawn link refers to. */
export function endId(end: HandLinkEnd): string {
  if (end.kind === 'device') return nodeId.device(Number(end.ref));
  if (end.kind === 'node') return nodeId.manual(Number(end.ref));
  return String(end.ref);
}

/** The end of a hand-drawn link a map node stands for, or null when it can't be linked (a client). */
export function endFor(id: string, name?: string): HandLinkEnd | null {
  if (/^\d+$/.test(id)) return { kind: 'device', ref: Number(id) };
  if (id.startsWith('node-')) return { kind: 'node', ref: Number(id.slice(5)) };
  if (id.startsWith('ext-')) return { kind: 'external', ref: id, name: name ?? null };
  return null;
}

/** Node kinds that sit above the network rather than in it. */
const UPSTREAM_KINDS = new Set(['modem', 'cloud']);

/**
 * Hand-added kinds that are where a network meets the outside, best first. One
 * in a part of the map is its top: the devices' ways up stop at the unmanaged
 * switches the manager can't read, so without it the map had to guess, and put
 * a router hanging off an access switch on top.
 */
const EDGE_KINDS = ['cloud', 'modem', 'firewall', 'router'];

/** The undrawn root over two or more devices that share the top row. */
const VIRTUAL_TOP = '__top-';

export function buildTopologyGraph(input: GraphInput): GraphOutput {
  const { devices, links, bridges, upstreams, nodes, handLinks, clients } = input;
  const deviceIds = new Set(devices.map((d) => nodeId.device(d.id)));
  // A neighbour linked by hand stays on the map, under the name it had when
  // linked, even after discovery stops seeing it, so its link can be removed.
  let externalNodes = [...input.externalNodes];
  const seenExt = new Set(externalNodes.map((e) => e.id));
  for (const hl of handLinks) {
    for (const end of [hl.a, hl.b]) {
      if (end.kind === 'external' && !seenExt.has(String(end.ref))) {
        seenExt.add(String(end.ref));
        externalNodes.push({ id: String(end.ref), name: end.name || 'Neighbour', address: '', platform: '', mac: '', caps: 'gone' });
      }
    }
  }
  // Network gear only: computers, servers, phones and UPSes that speak LLDP
  // are left out before anything is linked to them, so their cables go too.
  // One linked by hand is someone's interest and stays; one typed by hand
  // follows that type.
  let hiddenNeighbours = 0;
  const snmpBy = new Map((input.snmp ?? []).map((x) => [x.extId, x]));
  if (input.networkGearOnly) {
    const handEnds = new Set(handLinks.flatMap((hl) => [endId(hl.a), endId(hl.b)]));
    const before = externalNodes.length;
    externalNodes = externalNodes.filter((e) => handEnds.has(e.id) || snmpBy.has(e.id) || isNetworkGear(e, input.neighbourOverrides?.[e.id]?.kind));
    hiddenNeighbours = before - externalNodes.length;
  }
  const manualById = new Map(nodes.map((n) => [nodeId.manual(n.id), n]));
  const adj = new Map<string, Set<string>>();
  const ensure = (id: string) => { if (!adj.has(id)) adj.set(id, new Set()); return adj.get(id)!; };
  const connect = (a: string, b: string) => { if (adj.has(a) && adj.has(b) && a !== b) { adj.get(a)!.add(b); adj.get(b)!.add(a); } };

  for (const d of devices) ensure(nodeId.device(d.id));
  for (const e of externalNodes) ensure(e.id);
  for (const n of nodes) ensure(nodeId.manual(n.id));

  // ── Discovered links, resolved to their far end ──────────────────────────
  const discovered = links.filter((l) => l.link_type !== 'manual');
  const farEnd = new Map<number, string>();
  for (const link of discovered) {
    if (!link.from_device_id) continue;
    let dst: string | null = null;
    if (link.to_device_id) dst = nodeId.device(link.to_device_id);
    else if (link.external_id && externalNodes.some((e) => e.id === link.external_id)) dst = link.external_id;
    else {
      const ext = externalNodes.find((e) =>
        (link.neighbor_address && e.address === link.neighbor_address)
        || (link.neighbor_mac && e.mac === link.neighbor_mac)
        || (!link.neighbor_address && !link.neighbor_mac && link.neighbor_identity && e.name === link.neighbor_identity));
      if (ext) dst = ext.id;
    }
    if (dst) farEnd.set(link.id, dst);
  }
  // One edge per cable, less any hidden by hand (discussion #85). Hidden ones
  // are dropped before layout, so they don't pull a card towards where
  // discovery wrongly put it, and a neighbour only they reached goes too.
  const hidden = input.hidden ?? new Set<string>();
  // The same pair heard again over VLANs or VRRP is one line with a count (#367).
  let cables: Omit<GraphEdge, 'parallel'>[] = foldLogical(mergeCables(discovered, farEnd).filter((c) => !hidden.has(c.id)));
  // A UniFi device's uplink, as its console reports it (1.2): no port, and
  // not where discovery already drew a cable between the two.
  {
    const ends = new Set(externalNodes.map((e) => e.id));
    const drawn = new Set(cables.map((c) => [c.source, c.target].sort().join('|')));
    for (const u of input.unifiLinks ?? []) {
      const id = `unifi-${u.source}-${u.target}`;
      if (!ends.has(u.source) || !ends.has(u.target) || hidden.has(id) || drawn.has([u.source, u.target].sort().join('|'))) continue;
      cables.push({ id, kind: 'discovered', source: u.source, target: u.target, label: 'UniFi uplink' });
      drawn.add([u.source, u.target].sort().join('|'));
    }
    // One SNMP switch behind another (#729), with no port known at either end.
    // The id is a cable's, so a site's own operators can hide it too.
    for (const t of input.switchTrunks ?? []) {
      const id = `cable:${[t.source, t.target].sort().map((e) => `${e}@`).join('|')}`;
      if (!ends.has(t.source) || !ends.has(t.target) || hidden.has(id) || drawn.has([t.source, t.target].sort().join('|'))) continue;
      cables.push({ id, kind: 'discovered', source: t.source, target: t.target, role: 'root', rootPortAt: 'target' });
    }
  }

  // ── Computers that speak LLDP, grouped under their switch (#367) ─────────
  // A neighbour with no name and no capabilities is an end host. Two or more
  // under one device become one "N hosts" chip, opened by a click. One that
  // was named or typed by hand, or linked by hand, is someone's interest and
  // keeps its card, as does one heard from several devices.
  const hostChips: GraphNode[] = [];
  const hostChipEdges: GraphEdge[] = [];
  /**
   * Hosts in a chip, open or not. They follow their chip: a place saved for
   * one when it had a card of its own (before chips) would put it anywhere,
   * one under the switch and the next across the map.
   */
  const chipHosts = new Set<string>();
  {
    const handEnds = new Set(handLinks.flatMap((hl) => [endId(hl.a), endId(hl.b)]));
    const isHost = new Set(externalNodes
      .filter((e) => e.host && !input.neighbourOverrides?.[e.id] && !handEnds.has(e.id))
      .map((e) => e.id));
    const devicesOf = new Map<string, Set<string>>();
    for (const c of cables) {
      for (const [host, other] of [[c.target, c.source], [c.source, c.target]]) {
        if (!isHost.has(host)) continue;
        devicesOf.set(host, (devicesOf.get(host) ?? new Set<string>()).add(other));
      }
    }
    const under = new Map<string, string[]>();
    for (const [host, others] of devicesOf) {
      const [only] = [...others];
      if (others.size !== 1 || !deviceIds.has(only)) continue;
      under.set(only, [...(under.get(only) ?? []), host]);
    }
    const folded = new Set<string>();
    const rerouted = new Map<string, string>();
    for (const [dev, hosts] of under) {
      if (hosts.length < 2) continue;
      const chip = `hosts-${dev}`;
      const open = input.expandedClients.has(chip);
      ensure(chip); connect(dev, chip);
      hostChips.push({ id: chip, kind: 'clientGroup', x: 0, y: 0, data: { deviceId: chip, count: hosts.length, wireless: 0, expanded: open, hosts: true } });
      hostChipEdges.push({ id: `hostedge-${dev}`, kind: 'client', source: dev, target: chip, parallel: 0 });
      for (const h of hosts) {
        chipHosts.add(h);
        if (open) rerouted.set(h, chip);
        else folded.add(h);
      }
    }
    if (folded.size || rerouted.size) {
      cables = cables
        .filter((c) => !folded.has(c.source) && !folded.has(c.target))
        .map((c) => {
          // An opened chip's hosts hang from the chip, keeping their port labels.
          const host = rerouted.has(c.target) ? c.target : rerouted.has(c.source) ? c.source : null;
          return host ? { ...c, source: rerouted.get(host)!, target: host } : c;
        });
      for (const h of folded) adj.delete(h);
      externalNodes = externalNodes.filter((e) => !folded.has(e.id));
    }
  }
  for (const c of cables) connect(c.source, c.target);
  for (const hl of handLinks) connect(endId(hl.a), endId(hl.b));
  if (hidden.size) {
    const reached = new Set([...cables.flatMap((c) => [c.source, c.target]), ...handLinks.flatMap((hl) => [endId(hl.a), endId(hl.b)])]);
    // An SNMP device stays even with its links hidden: it's on the map on its own (#607).
    for (const e of externalNodes) if (!reached.has(e.id) && !snmpBy.has(e.id)) adj.delete(e.id);
    externalNodes = externalNodes.filter((e) => reached.has(e.id) || snmpBy.has(e.id));
  }

  // ── The internet, above the site's SNMP gateway ──────────────────────────
  // Only where discovery put the gateway on the map: the line from it to the
  // internet is its WAN, named by the interfaces it has a public address on.
  const internetNodes: GraphNode[] = [];
  const internetEdges: GraphEdge[] = [];
  /** Internet node → the gateway under it, for placing it over an arranged map. */
  const internetOver = new Map<string, string>();
  for (const i of input.internet ?? []) {
    const id = nodeId.internet(i.extId);
    if (!adj.has(i.extId) || adj.has(id)) continue;
    ensure(id); connect(id, i.extId);
    internetOver.set(id, i.extId);
    internetNodes.push({ id, kind: 'internet', x: 0, y: 0, data: { gateway: i.gateway, ok: i.ok, wan: i.wan, sourceId: i.sourceId, unifiId: i.unifiId } });
    const ifaces = i.wan.map((w) => w.iface).filter((n): n is string => !!n);
    internetEdges.push({
      id: `inetedge-${i.extId}`, kind: 'internet', source: id, target: i.extId, parallel: 0,
      label: ifaces.length ? ifaces.join(' · ') : undefined,
      ...(i.wan.length && i.wan.every((w) => w.up === false) ? { down: true } : {}),
    });
  }

  // ── Clients hang off the device they connect through ─────────────────────
  const clientNodes: GraphNode[] = [];
  const clientEdges: GraphEdge[] = [];
  const clientChips: string[] = [];
  let clientCount = 0;
  if (clients) {
    // A client learned on a port facing an unmanaged neighbour is behind that
    // neighbour, so it hangs there rather than on the switch that saw it.
    const neighbourOnPort = new Map<string, string>();
    for (const l of discovered) {
      const far = farEnd.get(l.id);
      // Not one folded into a hosts chip (#367): its clients stay on the switch.
      if (l.from_device_id && l.from_interface && far && !deviceIds.has(far) && adj.has(far)) {
        neighbourOnPort.set(`${l.from_device_id}:${l.from_interface.toLowerCase()}`, far);
      }
    }
    const byDevice = new Map<string, TopologyClient[]>();
    for (const c of clients) {
      const dev = nodeId.device(c.deviceId);
      if (!deviceIds.has(dev)) continue;
      const behind = c.behindNeighbour ? neighbourOnPort.get(`${c.deviceId}:${(c.interface ?? '').toLowerCase()}`) : undefined;
      const at = behind ?? dev;
      if (!byDevice.has(at)) byDevice.set(at, []);
      byDevice.get(at)!.push(c);
    }
    for (const [dev, list] of byDevice) {
      // By VLAN (#296): one chip per VLAN, each opening to its clients, so a
      // guest VLAN with hundreds of phones doesn't bury the few that matter.
      // A device whose clients are all in one VLAN (or none known) opens flat,
      // with the VLAN named on the count itself (#703).
      const byVlan = new Map<string, TopologyClient[]>();
      for (const c of list) {
        const k = c.vlan ?? 'No VLAN';
        if (!byVlan.has(k)) byVlan.set(k, []);
        byVlan.get(k)!.push(c);
      }
      const onlyVlan = input.groupClientsByVlan && byVlan.size === 1 ? list[0].vlan ?? undefined : undefined;
      // The count chip always stays: open, its clients hang from it as one
      // block, so they never mix with the device's real children in a row.
      const group = nodeId.clientGroup(dev);
      const open = input.expandedClients.has(dev);
      ensure(group); connect(dev, group);
      clientNodes.push({
        id: group, kind: 'clientGroup', x: 0, y: 0,
        data: { deviceId: dev, count: list.length, wireless: list.filter((c) => c.wireless).length, expanded: open, ...(onlyVlan ? { label: onlyVlan } : {}) },
      });
      clientEdges.push({ id: `cgedge-${dev}`, kind: 'client', source: dev, target: group, parallel: 0 });
      clientChips.push(dev);
      clientCount += list.length;
      const hang = (parent: string, members: TopologyClient[]) => {
        for (const c of members) {
          const id = nodeId.client(c.mac);
          ensure(id); connect(parent, id);
          clientNodes.push({ id, kind: 'client', x: 0, y: 0, data: { ...c } });
          clientEdges.push({ id: `cedge-${c.mac}`, kind: 'client', source: parent, target: id, parallel: 0, label: c.interface ?? undefined });
        }
      };
      const vlanChips = input.groupClientsByVlan && byVlan.size >= 2;
      const order = [...byVlan.keys()].sort((a, b) => (a === 'No VLAN' ? 1 : b === 'No VLAN' ? -1 : a.localeCompare(b, undefined, { numeric: true })));
      if (vlanChips) for (const label of order) clientChips.push(`${group}:vlan:${label}`);
      if (!open) continue;
      if (!vlanChips) { hang(group, list); continue; }
      for (const label of order) {
        const members = byVlan.get(label)!;
        const vg = `${group}:vlan:${label}`;
        const vOpen = input.expandedClients.has(vg);
        ensure(vg); connect(group, vg);
        clientNodes.push({
          id: vg, kind: 'clientGroup', x: 0, y: 0,
          data: { deviceId: vg, count: members.length, wireless: members.filter((c) => c.wireless).length, expanded: vOpen, label },
        });
        clientEdges.push({ id: `cvedge-${vg}`, kind: 'client', source: group, target: vg, parallel: 0 });
        if (vOpen) hang(vg, members);
      }
    }
  }

  // ── Spanning-tree parents, where the switches agree on one ───────────────
  const stpParent = new Map<string, string>();
  for (const u of upstreams) {
    if (u.confidence === 'resolved' && u.upstreamDeviceId != null) stpParent.set(nodeId.device(u.deviceId), nodeId.device(u.upstreamDeviceId));
    // An unmanaged switch spanning tree names as upstream (#260): hang the
    // device under it, so two switches on it show as siblings.
    else if (u.confidence === 'external-upstream' && u.viaLinkId != null) {
      const far = farEnd.get(u.viaLinkId);
      if (far) stpParent.set(nodeId.device(u.deviceId), far);
    }
  }
  const stpRoots = new Set<string>();
  const notes = new Map<string, string>();

  const unifiChildren = new Set((input.unifiLinks ?? []).map((l) => l.target));
  const pickRoot = (comp: string[]): string => {
    const managed = comp.filter((id) => deviceIds.has(id));
    let root: string | null = null;
    let verdict: RootVerdict | null = null;
    if (bridges.length && managed.length) {
      verdict = resolveStpRoot(managed, bridges);
      if (verdict.deviceId && managed.includes(verdict.deviceId)) { stpRoots.add(verdict.deviceId); root = verdict.deviceId; }
    }
    if (!root) {
      const inComp = new Set(comp);
      let bestScore = -1;
      for (const id of comp) {
        // A UniFi device with an uplink in the same part hangs below it.
        const score = (deviceIds.has(id) ? 1000 : 0) + (unifiChildren.has(id) ? 0 : 100) + [...(adj.get(id) || [])].filter((x) => inComp.has(x)).length;
        if (score > bestScore) { root = id; bestScore = score; }
      }
    }
    // A modem or "the internet" drawn by hand goes above the device it feeds.
    const above = [...(adj.get(root!) || [])].find((n) => UPSTREAM_KINDS.has(manualById.get(n)?.kind ?? ''));
    // The root may be managed all the same, on a part of the map no link joins
    // to this one (#729). Ids repeat between sites, so only in the same site.
    const sites = new Set(bridges.filter((b) => managed.includes(nodeId.device(b.device_id))).map((b) => b.site_id ?? null));
    const owner = verdict?.confidence === 'external'
      ? bridges.find((b) => (b.bridge_id ?? '').toLowerCase() === (verdict!.rootBridgeId ?? '').toLowerCase() && sites.has(b.site_id ?? null)) : undefined;
    const ownerName = owner && devices.find((d) => d.id === owner.device_id)?.name;
    if (ownerName && root) {
      notes.set(root, `Spanning-tree root is ${ownerName}, but no link on the map leads there`);
    } else if (verdict?.confidence === 'external' && root) {
      const named = input.stpDomains?.find((d) => d.rootBridgeId.toLowerCase() === (verdict!.rootBridgeId ?? '').toLowerCase())?.guessedName;
      notes.set(root, `Spanning-tree root is outside the managed fleet${verdict.rootBridgeId ? ` (${verdict.rootBridgeId}${named ? `, probably ${named}` : ''})` : ''}`);
    }
    return above ?? root!;
  };

  // ── Components, each a tree ───────────────────────────────────────────────
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const id of adj.keys()) {
    if (visited.has(id)) continue;
    const stack = [id];
    const comp: string[] = [];
    while (stack.length) {
      const n = stack.pop()!;
      if (visited.has(n)) continue;
      visited.add(n); comp.push(n);
      for (const m of adj.get(n) || []) if (!visited.has(m)) stack.push(m);
    }
    components.push(comp);
  }
  components.sort((a, b) => b.length - a.length);
  const loose = components.filter((c) => c.length === 1).map((c) => c[0]);

  // ── Tiers: each device under its way up (#367) ───────────────────────────
  const deviceById = new Map(devices.map((d) => [nodeId.device(d.id), d]));
  const tierOf = (id: string) => deviceTier(deviceById.get(id)?.device_type);
  const degree = (id: string) => adj.get(id)?.size ?? 0;
  // Which of two goes on top: a router before a switch; then the spanning-tree
  // root; then the one with more links; then by name, so it's always the same.
  const rootBridges = new Set<string>();
  if (bridges.length) {
    for (const comp of components) {
      const v = resolveStpRoot(comp.filter((id) => deviceIds.has(id)), bridges);
      if (v.deviceId) rootBridges.add(v.deviceId);
    }
  }
  const before = (a: string, b: string) =>
    tierOf(a) - tierOf(b)
    || Number(rootBridges.has(b)) - Number(rootBridges.has(a))
    || degree(b) - degree(a)
    || String(deviceById.get(a)?.name ?? a).localeCompare(String(deviceById.get(b)?.name ?? b));
  const upParent = input.waysUp?.length
    ? wayUpParents(input.waysUp, farEnd, (id) => adj.has(id), before, (a, b) => adj.get(a)?.has(b) ?? false)
    : null;
  const parentOfNode = (id: string) => upParent?.get(id) ?? stpParent.get(id);
  const externalIds = new Set(externalNodes.map((e) => e.id));
  const isExternal = (id: string) => externalIds.has(id);

  const overrideKind = new Map(Object.entries(input.neighbourOverrides ?? {}).map(([id, o]) => [id, o.kind ?? undefined]));
  /** Routers on top of their part of the map, for the "Gateway" chip. */
  const gateways = new Set<string>();
  const trees = components.filter((c) => c.length > 1).map((comp, ci) => {
    const inComp = new Set(comp);
    // pickRoot also marks the spanning-tree root and its note, so it runs either way.
    const stpTop = pickRoot(comp);
    const compParent = new Map([...(upParent ?? [])].filter(([k, v]) => inComp.has(k) && inComp.has(v)));
    // Where someone added the Internet, their modem, firewall or a router the
    // manager doesn't manage, that's the top, and everything hangs below it.
    // A neighbour discovery found, told what it really is (#260), counts too.
    // The internet above an SNMP gateway counts as one drawn by hand.
    const edgeRank = (id: string) => (internetOver.has(id) ? 0 : EDGE_KINDS.indexOf(manualById.get(id)?.kind ?? overrideKind.get(id) ?? ''));
    const edge = comp.filter((id) => edgeRank(id) >= 0).sort((a, b) => edgeRank(a) - edgeRank(b) || a.localeCompare(b))[0];
    const deviceTops = !edge && upParent ? pickTops(comp.filter((id) => deviceIds.has(id)), compParent, tierOf, before) : [];
    for (const t of deviceTops) if (tierOf(t) === 0) gateways.add(t);
    // A modem or "the internet" drawn by hand goes above the device it feeds.
    const tops = edge ? [edge] : deviceTops.map((t) => [...(adj.get(t) || [])].find((n) => UPSTREAM_KINDS.has(manualById.get(n)?.kind ?? '')) ?? t);
    // Under an edge, a managed device's way up only counts toward it: one that
    // leads away from the top (two switches each naming the other) would keep
    // a device waiting for a parent that only it reaches.
    const hops = new Map<string, number>();
    if (edge) {
      const q = [edge];
      hops.set(edge, 0);
      while (q.length) {
        const cur = q.shift()!;
        for (const n of adj.get(cur) || []) if (inComp.has(n) && !hops.has(n)) { hops.set(n, hops.get(cur)! + 1); q.push(n); }
      }
    }
    const upOf = (id: string) => {
      const up = parentOfNode(id);
      if (!edge || !up || isExternal(up)) return up;
      return (hops.get(up) ?? Infinity) < (hops.get(id) ?? Infinity) ? up : undefined;
    };
    // Two or more tops (a pair of gateway routers) share the top row, under a
    // root that isn't drawn.
    const root = tops.length > 1 ? `${VIRTUAL_TOP}${ci}` : tops[0] ?? stpTop;
    const children = new Map<string, string[]>([[root, tops.length > 1 ? [...tops] : []]]);
    const placed = new Set([root, ...(tops.length > 1 ? tops : [])]);
    const queue = tops.length > 1 ? [...tops] : [root];
    for (const t of tops.length > 1 ? tops : []) children.set(t, []);
    // A device goes under its way up (or failing that, its spanning-tree
    // parent) once that is placed; the rest attach to whichever neighbour
    // reaches them first.
    while (queue.length) {
      const cur = queue.shift()!;
      for (const n of adj.get(cur) || []) {
        if (!inComp.has(n) || placed.has(n)) continue;
        const real = upOf(n);
        if (real && real !== cur && inComp.has(real) && !placed.has(real)) {
          // An unmanaged switch a device goes up through, that only the device
          // below it hears: drawn between the two, not hanging under the device.
          if (!isExternal(real)) continue;
          placed.add(real); children.set(real, []); children.get(cur)!.push(real); queue.push(real);
          placed.add(n); children.set(n, []); children.get(real)!.push(n); queue.push(n);
          continue;
        }
        placed.add(n); children.set(n, []); children.get(cur)!.push(n); queue.push(n);
      }
    }
    // Anything left (its way up was never reached) attaches to any placed neighbour.
    let left = comp.filter((id) => !placed.has(id));
    while (left.length) {
      const count = left.length;
      for (const id of [...left]) {
        const at = [...(adj.get(id) || [])].find((n) => placed.has(n));
        if (!at) continue;
        placed.add(id); children.set(id, []); children.get(at)!.push(id);
        left = left.filter((x) => x !== id);
      }
      if (left.length === count) break;
    }
    return { rootId: root, children };
  });

  // Clients and their count chips are smaller cards than devices. A chip
  // naming its VLAN ("VLAN 300 · guests · 14 clients") needs a full slot, or
  // neighbouring chips overlap (#296).
  clientNodes.push(...hostChips);
  const clientIds = new Set(clientNodes.map((c) => c.id));
  const labelledChips = new Set(clientNodes.filter((c) => c.kind === 'clientGroup' && c.data.label).map((c) => c.id));
  // A neighbour reached only over tunnels (a WireGuard peer at another site)
  // isn't below its router in any sense: it's drawn beside it, on its row, and
  // takes no room in the tree, where it sat between the switches (#367).
  const tunnelPeers = new Map<string, string>();
  const parentOf = new Map<string, string>();
  if (upParent) {
    const handEnds = new Set(handLinks.flatMap((hl) => [endId(hl.a), endId(hl.b)]));
    for (const t of trees) {
      for (const [p, kids] of t.children) {
        for (const k of [...kids]) {
          if (!externalIds.has(k) || handEnds.has(k) || (t.children.get(k)?.length ?? 0) > 0) continue;
          const own = cables.filter((c) => c.source === k || c.target === k);
          if (!own.length || !own.every((c) => c.logical === 'tunnel')) continue;
          tunnelPeers.set(k, p);
          kids.splice(kids.indexOf(k), 1);
          t.children.delete(k);
        }
      }
    }
  }
  // Sizes are in slots (across) and rows (down the tree). Left to right a chip
  // or client is a short slot but a full card's width along the tree.
  const lr = input.direction === 'right';
  const laid = layoutForest(trees, loose, lr ? LR_LAYOUT : undefined, undefined,
    (id) => (id.startsWith(VIRTUAL_TOP) ? { w: 0, h: 0 }
      : labelledChips.has(id) ? (lr ? { w: 0.4, h: 0.75 } : { w: 1, h: 0.5 })
        : clientIds.has(id) ? (lr ? { w: 0.45, h: 0.75 } : { w: 0.75, h: 0.6 })
          : { w: 1, h: 1 }));
  for (const [peer, beside] of tunnelPeers) {
    const at = laid.positions.get(beside);
    if (!at) continue;
    const free = (x: number) => ![...laid.positions.values()].some((q) => Math.abs(q.y - at.y) < 0.5 && Math.abs(q.x - x) < 0.95);
    // Outside first, so the tunnel doesn't cross the row: left of a router on the left.
    const sides = at.x <= laid.widthSlots / 2 ? [-1, 1] : [1, -1];
    let placedAt: { x: number; y: number } | null = null;
    for (let step = 1; step <= 4 && !placedAt; step++) {
      for (const dir of sides) { if (free(at.x + dir * step * 1.1)) { placedAt = { x: at.x + dir * step * 1.1, y: at.y }; break; } }
    }
    laid.positions.set(peer, placedAt ?? { x: at.x + 1.1, y: at.y + 1 });
    parentOf.set(peer, beside);
  }
  // Automatic positions, in pixels.
  const auto = (id: string) => {
    const p = laid.positions.get(id) ?? { x: 0, y: 0 };
    return lr ? { x: p.y * LR_COL_W, y: p.x * LR_SLOT_H } : { x: p.x * SLOT_W, y: p.y * ROW_H };
  };
  // Where someone arranged the map by hand, that wins. A node with no saved
  // place but a saved parent goes where the layout would put it relative to
  // that parent, so a new switch or an opened client list appears next to what
  // it hangs from. Anything else unsaved goes below the arranged part.
  // Client chips and client cards go by their offset from what they hang
  // from (#644), never a place on the map: one saved at a place stayed there
  // when its device moved, and could open far off screen.
  const relIds = new Set(clientNodes.map((c) => c.id));
  const allSaved = new Map(Object.entries(input.saved ?? {}));
  const saved = Object.fromEntries([...allSaved]
    .filter(([id]) => !chipHosts.has(id) && !relIds.has(id) && !id.startsWith('crel-')));
  const savedAt = new Map(Object.entries(saved));
  for (const t of trees) for (const [p, kids] of t.children) for (const k of kids) parentOf.set(k, p);
  const relOffset = new Map<string, { x: number; y: number }>();
  for (const id of relIds) {
    const parent = parentOf.get(id);
    const off = allSaved.get(clientOffsetKey(id));
    if (off) { relOffset.set(id, off); continue; }
    // One saved before 1.2.0-beta.62 at a place: an offset from where what it
    // hangs from was saved, unless that's so far it was left behind.
    const old = allSaved.get(id);
    const from = parent ? allSaved.get(parent) : undefined;
    if (old && from && Math.abs(old.x - from.x) <= MAX_OLD_OFFSET && Math.abs(old.y - from.y) <= MAX_OLD_OFFSET) {
      relOffset.set(id, { x: old.x - from.x, y: old.y - from.y });
    }
  }
  const placed = new Map<string, { x: number; y: number }>();
  // Only what's on the map: places saved for cards not shown (closed clients,
  // gone neighbours) pushed everything unsaved down past them.
  const savedVals = [...savedAt].filter(([id]) => adj.has(id)).map(([, v]) => v);
  const anySaved = savedVals.length > 0;
  const belowY = anySaved ? Math.max(...savedVals.map((v) => v.y)) + ROW_H * 1.5 : 0;
  const unsavedTop = (() => {
    const ys = [...adj.keys()].filter((id) => !saved[id]).map((id) => auto(id).y);
    return ys.length ? Math.min(...ys) : 0;
  })();
  // Cards an unsaved card mustn't land on: every saved card, and each card
  // placed before it. Saved places are kept from an older map, so the layout's
  // offsets no longer fit around them once the map changes (a neighbour hidden,
  // a device added), and a card could sit exactly on one arranged by hand.
  const cardIds = new Set([
    ...deviceIds, ...externalNodes.filter((e) => !chipHosts.has(e.id)).map((e) => e.id), ...nodes.map((n) => nodeId.manual(n.id)),
    ...internetOver.keys(),
  ]);
  const takenCards = new Map(Object.entries(saved).filter(([id]) => cardIds.has(id)));
  const overlaps = (id: string, at: { x: number; y: number }) => [...takenCards].some(([other, q]) =>
    other !== id && Math.abs(q.x - at.x) < CARD_W && Math.abs(q.y - at.y) < CARD_H);
  /** The nearest free place along the card's row: sideways down the map, down it left to right. */
  const freeSpot = (id: string, at: { x: number; y: number }) => {
    if (!cardIds.has(id) || !overlaps(id, at)) return at;
    const step = lr ? { x: 0, y: LR_SLOT_H } : { x: SLOT_W, y: 0 };
    for (let k = 1; k <= 24; k++) {
      for (const dir of [1, -1]) {
        const tryAt = { x: at.x + dir * k * step.x, y: at.y + dir * k * step.y };
        if (!overlaps(id, tryAt)) return tryAt;
      }
    }
    return at;
  };
  const resolve = (id: string, depth = 0): { x: number; y: number } => {
    const hit = placed.get(id);
    if (hit) return hit;
    let out: { x: number; y: number };
    const off = relOffset.get(id);
    const offParent = off ? parentOf.get(id) : undefined;
    if (saved[id]) out = saved[id];
    else if (off && offParent && depth < 64) {
      const pp = resolve(offParent, depth + 1);
      out = { x: pp.x + off.x, y: pp.y + off.y };
    } else {
      const parent = parentOf.get(id);
      // The internet goes above its gateway wherever that was put: it's the
      // top of the tree, so it has no parent to go by.
      const under = internetOver.get(id);
      if (under && !parent && depth < 64 && hasSavedAncestor(under)) {
        const pu = resolve(under, depth + 1);
        const a = auto(id); const au = auto(under);
        out = { x: pu.x + (a.x - au.x), y: pu.y + (a.y - au.y) };
      } else if (parent && depth < 64 && hasSavedAncestor(parent)) {
        const pp = resolve(parent, depth + 1);
        const a = auto(id); const ap = auto(parent);
        out = { x: pp.x + (a.x - ap.x), y: pp.y + (a.y - ap.y) };
      } else if (anySaved) {
        const a = auto(id);
        out = { x: a.x, y: belowY + (a.y - unsavedTop) };
      } else out = auto(id);
      if (anySaved) out = freeSpot(id, out);
    }
    placed.set(id, out);
    if (cardIds.has(id)) takenCards.set(id, out);
    return out;
  };
  function hasSavedAncestor(id: string): boolean {
    let cur: string | undefined = id;
    for (let i = 0; cur && i < 64; i++) { if (saved[cur]) return true; cur = parentOf.get(cur); }
    return false;
  }
  const pos = (id: string) => resolve(id);

  const hasEdge = new Set<string>();
  const outNodes: GraphNode[] = [
    ...devices.map((d) => {
      const id = nodeId.device(d.id);
      return {
        id, kind: 'device' as const, ...pos(id),
        data: { ...d, isRootBridge: stpRoots.has(id), stpNote: notes.get(id) ?? null, orphan: loose.includes(id), gateway: gateways.has(id) } as Record<string, unknown>,
      };
    }),
    ...externalNodes.map((e) => {
      const o = input.neighbourOverrides?.[e.id];
      // An SNMP device (#607) goes by its own name and its role's icon, unless named or typed by hand.
      const sn = snmpBy.get(e.id);
      const name = o?.name || sn?.name || null;
      return { id: e.id, kind: 'external' as const, ...pos(e.id),
        data: {
          ...e, ...(name && name !== e.name ? { name, discoveredName: e.name } : {}),
          overrideKind: o?.kind ?? (sn ? ROLE_KIND[sn.role] : null),
          ...(sn ? { snmp: { sourceId: sn.sourceId, unifiId: sn.unifiId, role: sn.role, ok: sn.ok, quiet: sn.quiet } } : {}),
          ...(chipHosts.has(e.id) ? { inChip: true } : {}),
        } as Record<string, unknown> };
    }),
    ...nodes.map((n) => {
      const id = nodeId.manual(n.id);
      return { id, kind: 'manual' as const, ...pos(id), data: { ...n, orphan: loose.includes(id) } as Record<string, unknown> };
    }),
    ...clientNodes.map((c) => ({ ...c, ...pos(c.id) })),
    ...internetNodes.map((n) => ({ ...n, ...pos(n.id) })),
  ].map((n) => {
    const parent = parentOf.get(n.id);
    const withParent = parent && !parent.startsWith(VIRTUAL_TOP) ? { ...n, parent } : n;
    return saved[n.id] ? { ...withParent, pinned: true } : withParent;
  });

  // ── Edges ─────────────────────────────────────────────────────────────────
  const edges: GraphEdge[] = [];
  const pairCount = new Map<string, number>();
  const nextParallel = (a: string, b: string) => {
    const k = [a, b].sort().join('|');
    const n = pairCount.get(k) ?? 0;
    pairCount.set(k, n + 1);
    hasEdge.add(a); hasEdge.add(b);
    return n;
  };

  for (const cable of cables) {
    edges.push({ ...cable, parallel: nextParallel(cable.source, cable.target) });
  }
  for (const hl of handLinks) {
    const src = endId(hl.a);
    const dst = endId(hl.b);
    if (!adj.has(src) || !adj.has(dst)) continue;
    // The ports at each end, as typed (#260), then the label.
    const ports = hl.aPort || hl.bPort ? `${hl.aPort ?? '?'} ↔ ${hl.bPort ?? '?'}` : '';
    const label = [ports, hl.label].filter(Boolean).join(' · ') || undefined;
    edges.push({ id: `hand-${hl.id}`, kind: 'hand', source: src, target: dst, label, deleteId: hl.id, parallel: nextParallel(src, dst) });
  }
  for (const e of clientEdges) edges.push(e);
  for (const e of hostChipEdges) edges.push(e);
  for (const e of internetEdges) edges.push({ ...e, parallel: nextParallel(e.source, e.target) });

  const orphanCount = devices.filter((d) => !hasEdge.has(nodeId.device(d.id)) && loose.includes(nodeId.device(d.id))).length;
  return { nodes: outNodes, edges, orphanCount, hiddenNeighbours, clientChips, clientCount };
}

/**
 * What drew a link other than neighbour discovery: a routing adjacency
 * (#373, #564), or a tunnel's settings (#627), named by its kind.
 */
const routingLink = (t: string | null | undefined, platform?: string | null): string | undefined =>
  t === 'ospf' ? 'OSPF' : t === 'isis' ? 'IS-IS' : t === 'tunnel' ? (platform || 'Tunnel') : undefined;

/**
 * One edge per cable. Each end of a cable reports it (A sees B on ether5, B sees
 * A on sfp1), and a pair of switches can be joined by two cables, one of them
 * blocked by spanning tree. Two reports are the same cable when their ports
 * match up; the cable takes the more telling role of its two ends.
 */
export function mergeCables(
  discovered: TopologyLink[],
  farEnd: Map<number, string>,
): Omit<GraphEdge, 'parallel'>[] {
  interface Cable { a: string; b: string; aPort?: string; bPort?: string; aType?: string; bType?: string; aBond?: string; bBond?: string; roles: string[]; protocol?: string; rootAt?: 'a' | 'b' | 'both'; ids: number[]; ospf?: string; down?: boolean; settings?: boolean }
  const cables: Cable[] = [];
  // A root report is the reporting port's role, unless the server merged both
  // ends' reports into this row: then root_end says which end it was.
  const rootSide = (l: TopologyLink, fromSide: 'a' | 'b'): 'a' | 'b' | 'both' =>
    l.root_end === 'both' ? 'both' : l.root_end === 'to' ? (fromSide === 'a' ? 'b' : 'a') : fromSide;
  for (const l of discovered) {
    const dst = farEnd.get(l.id);
    if (!l.from_device_id || !dst) continue;
    const src = String(l.from_device_id);
    const fromPort = l.from_interface || undefined;
    const toPort = l.to_interface || undefined;
    const fromType = l.from_interface_type || undefined;
    const fromBond = l.from_interface_bond || undefined;
    // A tunnel's settings (#627) name its own interface: it's the same line
    // only as a report on that interface, never folded into a cable.
    const fromSettings = l.link_type === 'tunnel';
    const same = cables.find((c) => {
      if (fromSettings || c.settings) return !!fromPort && ((c.a === src && c.b === dst && c.aPort === fromPort) || (c.a === dst && c.b === src && c.bPort === fromPort));
      if (c.a === src && c.b === dst) {
        // The same end reported twice (LLDP and MNDP on one port).
        return !fromPort || !c.aPort || c.aPort === fromPort;
      }
      if (c.a === dst && c.b === src) {
        // The server pairs LLDP with CDP only on complete port evidence.
        // Don't undo that decision by treating a missing port as a wildcard.
        const mixed = (c.protocol === 'lldp' && l.link_type === 'cdp')
          || (c.protocol === 'cdp' && l.link_type === 'lldp');
        if (mixed && !(fromPort?.trim() && toPort?.trim() && c.aPort?.trim() && c.bPort?.trim())) return false;
        // The other end: its ports must agree with this report where both are known.
        const portsAgree = (!fromPort || !c.bPort || c.bPort === fromPort) && (!toPort || !c.aPort || c.aPort === toPort);
        return portsAgree;
      }
      return false;
    });
    if (same) {
      if (same.a === src) { same.aPort ??= fromPort; same.bPort ??= toPort; same.aType ??= fromType; same.aBond ??= fromBond; } else { same.bPort ??= fromPort; same.aPort ??= toPort; same.bType ??= fromType; same.bBond ??= fromBond; }
      if (l.stp_role) same.roles.push(l.stp_role);
      if (l.stp_role === 'root') {
        const side = rootSide(l, same.a === src ? 'a' : 'b');
        same.rootAt = same.rootAt && same.rootAt !== side ? 'both' : side;
      }
      same.ids.push(l.id);
      if (routingLink(l.link_type) && l.link_state === 'down') same.down = true;
      if (!same.ospf && routingLink(l.link_type, l.neighbor_platform)) same.ospf = routingLink(l.link_type, l.neighbor_platform);
    } else {
      cables.push({ a: src, b: dst, aPort: fromPort, bPort: toPort, aType: fromType, aBond: fromBond, roles: l.stp_role ? [l.stp_role] : [], protocol: l.link_type, ids: [l.id],
        ...(fromSettings ? { settings: true } : {}),
        ...(l.stp_role === 'root' ? { rootAt: rootSide(l, 'a') } : {}),
        ...(routingLink(l.link_type) ? { ospf: routingLink(l.link_type, l.neighbor_platform), down: l.link_state === 'down' } : {}) });
    }
  }
  const used = new Map<string, number>();
  return cables.map((c) => {
    const role = c.roles.some((r) => r === 'alternate' || r === 'backup') ? 'blocked'
      : c.roles.includes('root') ? 'root'
        : c.roles.includes('designated') ? 'designated' : undefined;
    const ports = c.aPort && c.bPort ? `${c.aPort} ↔ ${c.bPort}` : c.aPort ?? c.bPort ?? '';
    // Built from the ends, not a row id: discovery rewrites its rows on every
    // poll, and a link's saved attachment points must survive that.
    const ends = [`${c.a}@${c.aPort ?? ''}`, `${c.b}@${c.bPort ?? ''}`].sort();
    const base = `cable:${ends.join('|')}`.replace(/[^A-Za-z0-9:_.|@-]/g, '_');
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    // Two cables between the same switches with ports unknown would share an id.
    const id = n ? `${base}.${n}` : base;
    const kind: PortKind = linkKind(portKind(c.aPort, c.aType), portKind(c.bPort, c.bType));
    return {
      id, kind: 'discovered' as const, source: c.a, target: c.b, label: ports || undefined, role,
      // Both ends calling it their root port can't be told apart: no direction.
      ...(role === 'root' && (c.rootAt === 'a' || c.rootAt === 'b') ? { rootPortAt: c.rootAt === 'a' ? 'source' as const : 'target' as const } : {}),
      ...(kind !== 'physical' ? { logical: kind } : {}),
      ...(c.ospf ? { ospf: c.ospf, ...(c.down ? { down: true } : {}) } : {}),
      ...(c.aBond || c.bBond ? { bonds: (c.aPort && c.bPort ? [c.aBond, c.bBond] : [c.aPort ? c.aBond : c.bBond, undefined]) as [string | undefined, string | undefined] } : {}),
    };
  });
}

/**
 * One line per pair of cards for what isn't a cable (#367). Two routers heard
 * over CDP on vlan10...vlan98 and vrrp10...vrrp98 beside the cable between
 * them drew 16 lines. Sightings on logical ports and tunnels fold into the
 * pair's first cable, which lists them; with no cable, into the first of
 * them. Every cable stays: two cables between two switches are two lines.
 */
export function foldLogical<E extends Omit<GraphEdge, 'parallel'>>(cables: E[]): E[] {
  const pairOf = (c: E) => [c.source, c.target].sort().join('|');
  const keeper = new Map<string, E>();
  for (const c of cables) {
    const k = pairOf(c);
    const cur = keeper.get(k);
    if (!cur || (cur.logical && !c.logical)) keeper.set(k, c);
  }
  const out: E[] = [];
  const into = new Map<E, E>();
  for (const c of cables) {
    const keep = keeper.get(pairOf(c))!;
    if (c === keep || !c.logical) { const copy = { ...c }; into.set(c, copy); out.push(copy); }
  }
  for (const c of cables) {
    const keep = keeper.get(pairOf(c))!;
    if (c === keep || !c.logical) continue;
    const target = into.get(keep)!;
    target.folded = [...(target.folded ?? []), c.label ?? 'port not known'];
  }
  return out;
}
