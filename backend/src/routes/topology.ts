import { loadBondMembers } from '../services/topology/bondMembers';
import { topologyForViewer } from '../utils/topologyViewer';
import { monitorAddressRefusal } from '../utils/monitorAccess';
import { siblingLinkIds } from '../utils/topologySiblings';
import { hostMacs, nameHosts, type KnownClient, type KnownNeighbor } from '../utils/topologyHosts';
import { Router, Request, Response } from 'express';
import { query, queryOne } from '../config/database';
import { CLIENT_NAMES_CTE, CLIENT_NAMES_JOIN, CLIENT_SIGHTINGS, CLIENT_SIGHTING_ORDER, INFRA_MAC, INFRA_PORTS_CTE, currentIpOrder } from '../utils/clientPorts';
import { requireAuth, requireWrite, isSiteScoped } from '../middleware/auth';
import { siteScopeDevices, siteScopeByDevice, siteList, type SiteScope } from '../utils/siteScope';
import { siteSnmpDevices, isGatewayNeighbour, onePerDevice } from '../services/topology/siteGateway';
import { siteUnifiDevices } from '../services/unifi';
import { placeUnifi, unifiNodeId } from '../utils/unifiTopology';
import { keyInReach, topologyKeyEnds, type MapReach } from '../utils/topologyKeys';
import { stpDomains, resolveStpUpstreams } from '../utils/stpUpstream';
import { deviceWaysUp } from '../services/topology/wayUp';
import { snmpSwitchLinks, type SwitchTrunk } from '../services/topology/snmpSwitchLinks';
import { rateMbps } from '../utils/linkSpeed';
import { ospfTopologyLinks, type OspfPeerRow } from '../services/topology/ospfLinks';
import { tunnelTopologyLinks, type TunnelEndRow, type MtmTunnelRow } from '../services/topology/tunnelLinks';
import { activeSite, writableScope, targetSite } from '../middleware/site';
import { roleInSite, roleAtLeast, roleOnDevice } from '../utils/siteAccess';
import { clientAttachments, vlanLabel, type ClientSighting } from '../utils/topologyClients';
import { PollerService } from '../services/PollerService';
import {
  buildTopology,
  type LinkRow,
  type TopoDevice,
} from '../services/topology/buildTopology';

const router = Router();
router.use(requireAuth);
// Hand-drawn links and nodes check the caller's role in their site in each handler (P1-7).

/**
 * The devices, nodes, hand-drawn links and clients a site-scoped account's map
 * holds in these sites (P1-7): what it may see of the saved arrangement, hidden
 * links and colors, and change. Clients are read only when a key names one.
 */
async function mapReach(scope: SiteScope, ext: Set<string> | null, keys: string[]): Promise<MapReach> {
  const inSite = siteScopeDevices(scope);
  const byDevice = siteScopeByDevice(scope, 'device_id');
  const where = (p: string | null) => (p ? `WHERE ${p}` : '');
  const needClients = keys.some((k) => topologyKeyEnds(k).some((e) => e.kind === 'client'));
  const [devices, nodes, hands, clients] = await Promise.all([
    query<{ id: number }>(`SELECT id FROM devices ${where(inSite)}`),
    query<{ id: number }>(`SELECT id FROM topology_nodes ${where(inSite)}`),
    query<{ id: number }>(`SELECT id FROM topology_hand_links ${where(inSite)}`),
    needClients
      ? query<{ mac: string }>(`SELECT DISTINCT LOWER(mac_address) AS mac FROM clients ${where(byDevice)}`)
      : Promise.resolve([] as { mac: string }[]),
  ]);
  return {
    devices: new Set(devices.map((r) => r.id)),
    nodes: new Set(nodes.map((r) => r.id)),
    hands: new Set(hands.map((r) => r.id)),
    clients: new Set(clients.map((r) => r.mac)),
    ext,
  };
}

/** For a site-scoped account, refuses keys naming anything outside the sites it can change. */
async function refuseKeysOutOfReach(req: Request, res: Response, keys: string[]): Promise<boolean> {
  if (!isSiteScoped(req.user) || keys.length === 0) return false;
  const reach = await mapReach(writableScope(req), null, keys);
  const bad = keys.find((k) => !keyInReach(k, reach));
  if (!bad) return false;
  res.status(403).json({ error: `That part of the map is in a site you can't change (${bad.slice(0, 60)}).` });
  return true;
}

let pollerService: PollerService | null = null;
export function setPollerService(p: PollerService): void {
  pollerService = p;
}


interface BridgeRow {
  device_id: number;
  bridge_name: string;
  /** This bridge's own id, "priority.MAC" — how a root is matched to a device. */
  bridge_id: string | null;
  root_bridge: boolean | null;
  root_bridge_id: string | null;
  root_port: string | null;
  root_path_cost: number | null;
  protocol_mode: string | null;
  designated_bridge_id: string | null;
  designated_port_id: string | null;
  designated_cost: number | null;
  site_id?: number | null;
  /** A port of this bridge leads to another managed device. */
  faces_managed?: boolean;
}

/**
 * The discovered graph for the sites in scope. Links are filtered on their
 * *from* device: a link out of the site still shows, and resolves to an
 * external node, which is the honest picture of an uplink to somewhere else (#130).
 */
async function mapGraph(siteId: SiteScope) {
  const devFilter = siteScopeDevices(siteId);
  const fromFilter = siteScopeByDevice(siteId, 'tl.from_device_id');
  const ifFilter = siteScopeByDevice(siteId, 'device_id');
  const brFilter = siteScopeByDevice(siteId, 'db.device_id');
  const [devices, allLinks, deviceMacs, bridges] = await Promise.all([
    query<TopoDevice>(
      `SELECT id, site_id, name, ip_address, model, device_type, status, ros_version, ip_addresses_jsonb, wifi_role
       FROM devices ${devFilter ? `WHERE ${devFilter}` : ''} ORDER BY name ASC`
    ),
    query<LinkRow>(
      `SELECT tl.*,
              fd.name AS from_device_name,
              td.name AS to_device_name,
              fi.type AS from_interface_type,
              fi.mac_address AS from_interface_mac,
              -- The bond the reporting port is in, from the device's own bonds:
              -- LLDP names the far end's bond, never this one's (#367).
              (SELECT b.name FROM interfaces b
                WHERE b.device_id = tl.from_device_id AND b.type = 'bond'
                  AND tl.from_interface = ANY(string_to_array(replace(COALESCE(b.config_json->>'slaves', ''), ' ', ''), ','))
                LIMIT 1) AS from_interface_bond
       FROM topology_links tl
       LEFT JOIN devices fd ON fd.id = tl.from_device_id
       LEFT JOIN devices td ON td.id = tl.to_device_id
       -- What kind of port reported it: a VLAN or a tunnel isn't a cable (#367).
       LEFT JOIN interfaces fi ON fi.device_id = tl.from_device_id AND fi.name = tl.from_interface
       ${fromFilter ? `WHERE ${fromFilter}` : ''}
       ORDER BY tl.discovered_at DESC`
    ),
    // Every interface MAC in the fleet, so a neighbour seen only by MAC — an LLDP
    // sighting across a trunk port carries no address — still resolves to its device.
    query<{ device_id: number; mac_address: string }>(
      `SELECT device_id, mac_address FROM interfaces WHERE mac_address IS NOT NULL
         ${ifFilter ? `AND ${ifFilter}` : ''}
       UNION
       SELECT device_id, mac_address FROM wireless_interfaces WHERE mac_address IS NOT NULL
         ${ifFilter ? `AND ${ifFilter}` : ''}`
    ),
    // What each bridge reports about the spanning tree. Authoritative, and the
    // reason the root is no longer guessed from port roles (#131).
    // faces_managed: a port of this bridge leads to another managed device,
    // seen from either end. A bridge with none (a router-mode LAN, its
    // management on a port outside the bridge) is a tree of its own on
    // purpose, not one cut off by a link dropping BPDUs (D507).
    query<BridgeRow>(
      `SELECT db.device_id, db.bridge_name, db.bridge_id, db.root_bridge, db.root_bridge_id,
              db.root_port, db.root_path_cost, db.protocol_mode, db.designated_bridge_id, db.designated_port_id, db.designated_cost,
              (SELECT site_id FROM devices WHERE id = db.device_id) AS site_id,
              (EXISTS (
                 SELECT 1 FROM topology_links tl
                  WHERE tl.from_device_id = db.device_id AND tl.to_device_id IS NOT NULL AND tl.to_device_id <> db.device_id
                    AND (tl.bridge_name = db.bridge_name
                         OR EXISTS (SELECT 1 FROM bridge_vlan_entries bp
                                     WHERE bp.device_id = db.device_id AND bp.bridge = db.bridge_name
                                       AND bp.port = ANY(string_to_array(tl.from_interface, '/'))))
               ) OR EXISTS (
                 SELECT 1 FROM topology_links tl
                  WHERE tl.to_device_id = db.device_id AND tl.from_device_id <> db.device_id
                    AND (db.bridge_name = ANY(string_to_array(tl.to_interface, '/'))
                         OR EXISTS (SELECT 1 FROM bridge_vlan_entries bp
                                     WHERE bp.device_id = db.device_id AND bp.bridge = db.bridge_name
                                       AND bp.port = ANY(string_to_array(tl.to_interface, '/'))))
               )) AS faces_managed
         FROM device_bridges db ${brFilter ? `WHERE ${brFilter}` : ''}`
    ),
  ]);

  // Two devices heard over a VLAN that a managed switch sees on two of its
  // ports are siblings behind that switch, not one cable apart (Discussion #85).
  const siblings = await siblingLinksIn(allLinks);
  const graph = buildTopology(devices, siblings.size ? allLinks.filter((l) => !siblings.has(l.id)) : allLinks, [], deviceMacs);
  return { devices, allLinks, deviceMacs, bridges, graph };
}

/** The links that are siblings heard through a managed switch (utils/topologySiblings). */
async function siblingLinksIn(links: LinkRow[]): Promise<Set<number>> {
  const candidates = links.filter((l) => l.from_interface_type === 'vlan' && l.to_device_id != null && l.from_device_id != null
    && l.from_interface_mac && l.neighbor_mac);
  if (candidates.length === 0) return new Set();
  const macs = [...new Set(candidates.flatMap((l) => [l.from_interface_mac!.toUpperCase(), l.neighbor_mac!.toUpperCase()]))];
  // Wired sightings only: a MAC heard over Wi-Fi isn't behind a switch port,
  // and counting it hid a real cable to a router-mode AP (Discussion #85).
  const sightings = await query<{ device_id: number; mac: string; port: string | null }>(
    `SELECT c.device_id, UPPER(c.mac_address) AS mac, c.interface_name AS port
       FROM clients c WHERE c.active AND c.client_type = 'wired' AND UPPER(c.mac_address) = ANY($1::text[])`, [macs]).catch(() => []);
  return siblingLinkIds(candidates, sightings);
}

/** OSPF and IS-IS adjacencies in scope, which cross tunnels discovery can't (#373, #564). */
async function ospfPeersIn(siteId: SiteScope): Promise<OspfPeerRow[]> {
  const fromFilter = siteScopeByDevice(siteId, 'tl.from_device_id');
  return query<OspfPeerRow>(
    `SELECT r.device_id, r.protocol, r.remote_id, r.remote_address, r.remote_mac, r.local_interface,
            i.type AS local_interface_type, r.state, r.up
       FROM routing_peers r
       LEFT JOIN interfaces i ON i.device_id = r.device_id AND i.name = r.local_interface
      WHERE r.protocol IN ('ospf', 'isis') ${fromFilter ? `AND ${siteScopeByDevice(siteId, 'r.device_id')}` : ''}`
  ).catch(() => [] as OspfPeerRow[]);
}

/**
 * Tunnels in scope, for links from their settings (#627): IPsec peers and
 * EoIP/GRE/IPIP tunnels as the slow poll found them, WireGuard peers (up when
 * the last handshake is under 15 minutes old), and the manager's own IPsec
 * tunnels. Disabled ones are left out.
 */
async function tunnelsIn(siteId: SiteScope): Promise<{ rows: TunnelEndRow[]; mtm: MtmTunnelRow[] }> {
  const t = siteScopeByDevice(siteId, 't.device_id');
  const w = siteScopeByDevice(siteId, 'w.device_id');
  const [tunnels, wg, mtm] = await Promise.all([
    query<TunnelEndRow>(
      `SELECT t.device_id, t.kind, t.name, t.remote_address AS remote, NULL AS allowed, (t.status = 'up') AS up
         FROM device_tunnels t
        WHERE t.kind IN ('ipsec', 'eoip', 'gre', 'ipip') AND t.status <> 'disabled' ${t ? `AND ${t}` : ''}`
    ).catch(() => [] as TunnelEndRow[]),
    query<TunnelEndRow>(
      `SELECT w.device_id, 'wireguard' AS kind, COALESCE(w.interface, w.name, '') AS name, w.endpoint AS remote,
              w.allowed_address AS allowed,
              (w.last_handshake_sec IS NOT NULL AND w.last_handshake_sec + EXTRACT(EPOCH FROM NOW() - w.updated_at) < 900) AS up
         FROM wireguard_peers w
        WHERE NOT w.disabled AND NOT w.interface_disabled ${w ? `AND ${w}` : ''}`
    ).catch(() => [] as TunnelEndRow[]),
    query<MtmTunnelRow>(`SELECT name, a_device_id, b_device_id FROM ipsec_tunnels`).catch(() => [] as MtmTunnelRow[]),
  ]);
  return { rows: [...tunnels, ...wg], mtm };
}

/** Interface MAC → device, for IS-IS neighbours, which are named by MAC (#564). A MAC two devices share names neither. */
async function macIndex(peers: OspfPeerRow[]): Promise<Map<string, number>> {
  const macs = [...new Set(peers.map((p) => p.remote_mac?.toUpperCase()).filter((m): m is string => !!m))];
  if (macs.length === 0) return new Map();
  const rows = await query<{ mac: string; device_ids: number[] }>(
    `SELECT UPPER(mac_address) AS mac, ARRAY_AGG(DISTINCT device_id) AS device_ids
       FROM interfaces WHERE UPPER(mac_address) = ANY($1::text[]) GROUP BY UPPER(mac_address)`, [macs]).catch(() => []);
  return new Map(rows.filter((r) => r.device_ids.length === 1).map((r) => [r.mac, r.device_ids[0]]));
}

/** The neighbours (ext- ids) on the map of these sites. */
async function neighboursIn(siteId: SiteScope): Promise<Set<string>> {
  const { devices, graph } = await mapGraph(siteId);
  const peers = await ospfPeersIn(siteId);
  const ospf = ospfTopologyLinks(peers, devices, graph.links, graph.externalNodes, await macIndex(peers));
  // SNMP devices discovery didn't place are on the map by their own id (#607).
  const snmp = (await siteSnmpDevices(siteList(siteId)).catch(() => [])).map((g) => `ext-snmp${g.sourceId}`);
  // So are UniFi devices (1.2); a few of these ids are neighbours' already.
  const unifi = (await siteUnifiDevices(siteList(siteId)).catch(() => [])).map((d) => unifiNodeId(d.id));
  return new Set([...graph.externalNodes, ...ospf.externalNodes].map((n) => n.id).concat(snmp, unifi));
}

// GET /api/topology
router.get('/', async (req, res) => {
  const siteId = activeSite(req);
  const { devices, allLinks, deviceMacs, bridges, graph } = await mapGraph(siteId);

  // Your own nodes and their links (#147), in the sites in view.
  const nodeFilter = siteScopeDevices(siteId);
  const nodeRows = await query<TopoNodeRow>(
    `SELECT id, site_id, name, kind, address, notes FROM topology_nodes ${nodeFilter ? `WHERE ${nodeFilter}` : ''} ORDER BY name`
  );
  // Whether the monitored ones answer ping (#708).
  const monitors = new Map((nodeRows.length === 0 ? [] : await query<NodeMonitorRow>(
    `SELECT t.node_id, COALESCE(s.state, 'unknown') AS state, s.reason, s.last_ok_at, s.latency_ms
       FROM monitor_targets t LEFT JOIN monitor_state s ON s.target_id = t.id
      WHERE t.enabled AND t.check_type = 'icmp' AND t.node_id = ANY($1::int[])`, [nodeRows.map((n) => n.id)]))
    .map(({ node_id, ...m }) => [node_id, m]));
  const nodes = nodeRows.map((n) => ({ ...n, monitor: monitors.get(n.id) ?? null }));
  const handRows = await query<HandLinkRow>(
    `SELECT * FROM topology_hand_links ${nodeFilter ? `WHERE ${nodeFilter}` : ''} ORDER BY id`
  );
  const handLinks = handRows.map(toHandLink);

  // How the map has been arranged by hand, if it has (#147).
  const [posRows, anchorRows, hiddenRows] = await Promise.all([
    query<{ node_key: string; x: number; y: number }>(`SELECT node_key, x, y FROM topology_positions`),
    query<{ edge_key: string; source_handle: string | null; target_handle: string | null; color: string | null }>(
      `SELECT edge_key, source_handle, target_handle, color FROM topology_edge_anchors`),
    // Discovered links someone hid (discussion #85).
    query<{ edge_key: string; label: string | null; hidden_at: string; hidden_by_name: string | null }>(
      `SELECT h.edge_key, h.label, h.hidden_at, u.username AS hidden_by_name
         FROM topology_hidden_links h LEFT JOIN users u ON u.id = h.hidden_by ORDER BY h.hidden_at DESC`),
  ]);
  const layout = {
    positions: Object.fromEntries(posRows.map((r) => [r.node_key, { x: Number(r.x), y: Number(r.y) }])),
    anchors: Object.fromEntries(anchorRows.filter((r) => r.source_handle || r.target_handle)
      .map((r) => [r.edge_key, { sourceHandle: r.source_handle, targetHandle: r.target_handle }])),
    // A color per link (#260).
    colors: Object.fromEntries(anchorRows.filter((r) => r.color).map((r) => [r.edge_key, r.color])),
  };
  // A name and type for neighbours discovery found (#260).
  const overrideRows = await query<{ ext_id: string; name: string | null; kind: string | null }>(
    `SELECT ext_id, name, kind FROM topology_neighbour_overrides`);
  const neighbourOverrides = Object.fromEntries(overrideRows.map((r) => [r.ext_id, { name: r.name, kind: r.kind }]));

  // Client devices, attached where they really connect (#147). Only when asked:
  // a large site has thousands.
  const clients = req.query.clients === '1' && !req.user?.topologyOnly ? await topologyClients(siteId) : undefined;

  // Spanning tree gives a directed, loop-free view that neighbour discovery
  // cannot: which neighbour on an ambiguous port is actually upstream, how deep
  // each device sits, and which trees are separate. Resolved server-side so the
  // rollout warning and the diagram agree on one answer (#131 follow-on).
  const upstreams = resolveStpUpstreams(bridges, allLinks, await loadBondMembers());

  // A cable spanning tree proves (the designated bridge on a root port) that
  // discovery's filtering dropped, typically a switch seen only by CDP or MNDP
  // on a port that sees many: drawn as a spanning-tree link (#260).
  const stpLinks: typeof graph.links = [];
  const joined = (a: number, b: number) => graph.links.some((l) =>
    (l.from_device_id === a && l.to_device_id === b) || (l.from_device_id === b && l.to_device_id === a));
  for (const u of upstreams) {
    if (u.confidence !== 'resolved' || u.method !== 'designated' || u.upstreamDeviceId == null) continue;
    if (joined(u.deviceId, u.upstreamDeviceId)) continue;
    const b = bridges.find((x) => x.device_id === u.deviceId && x.bridge_name === u.bridgeName);
    stpLinks.push({
      id: -(1_000_000 + stpLinks.length), from_device_id: u.deviceId, from_interface: b?.root_port ?? null,
      to_device_id: u.upstreamDeviceId, to_interface: null, neighbor_address: null, neighbor_identity: null,
      neighbor_platform: null, neighbor_mac: null, stp_role: 'root', stp_state: 'forwarding', bridge_name: u.bridgeName,
      neighbor_caps: null, link_type: 'stp', discovered_by: null,
      from_device_name: devices.find((d) => d.id === u.deviceId)?.name ?? null,
      to_device_name: devices.find((d) => d.id === u.upstreamDeviceId)?.name ?? null,
    });
  }

  // Links from OSPF and IS-IS adjacencies, which cross tunnels discovery can't (#373, #564).
  const ospfPeers = await ospfPeersIn(siteId);
  const ospf = ospfTopologyLinks(ospfPeers, devices, [...graph.links, ...stpLinks], graph.externalNodes, await macIndex(ospfPeers));

  // Links from tunnels' settings (#627), between managed devices on the map.
  const tunnels = await tunnelsIn(siteId);
  const tunnelLinks = tunnelTopologyLinks(tunnels.rows, tunnels.mtm, devices);

  // Each device's way up, for the tiered layout (#367): the gateway on top.
  // Best-effort; without it the map falls back to the spanning-tree tree.
  const waysUp = await deviceWaysUp(siteScopeDevices(siteId, 'd')).catch((e) => {
    console.warn(`[Topology] way up: ${(e as Error).message}`);
    return [];
  });

  // The internet above each site's SNMP gateway, where discovery put the
  // gateway on the map: its WAN interfaces and public addresses.
  const externalNodes = [...graph.externalNodes, ...ospf.externalNodes];
  // Every SNMP device discovery put there keeps its name and gets its role's
  // icon (#607); only a gateway has the internet above it.
  type SnmpDevice = Awaited<ReturnType<typeof siteSnmpDevices>>[number];
  // An entry has a sourceId (SNMP), a unifiId (UniFi), or both: the device page each opens.
  const internet: { extId: string; sourceId?: number; unifiId?: number; gateway: string; ok: boolean; wan: SnmpDevice['wan'] }[] = [];
  const snmp: { extId: string; sourceId?: number; unifiId?: number; name: string; role: SnmpDevice['role']; ok: boolean; quiet?: boolean }[] = [];
  const discoveredCount = externalNodes.length;
  const managedAddresses = new Set(devices.map((d) => String(d.ip_address ?? '').trim().toLowerCase()).filter(Boolean));
  // One node per device, though it may be an SNMP device in several sites.
  const snmpDevices = onePerDevice(await siteSnmpDevices(siteList(siteId)).catch(() => []));
  for (const g of snmpDevices) {
    let placed = false;
    for (const n of externalNodes.slice(0, discoveredCount)) {
      if (snmp.some((i) => i.extId === n.id) || !isGatewayNeighbour(g, { address: n.address, name: n.name })) continue;
      placed = true;
      snmp.push({ extId: n.id, sourceId: g.sourceId, name: g.name, role: g.role, ok: g.ok });
      if (g.role === 'gateway') internet.push({ extId: n.id, sourceId: g.sourceId, gateway: g.name, ok: g.ok, wan: g.wan });
    }
    // Discovery leaves off a device it can't place, one heard on a VLAN with a
    // dozen others say (#607): an SNMP device is still on the map, on its own,
    // to be dragged into place and linked by hand. One that is also managed as
    // a MikroTik device is already there.
    if (placed || managedAddresses.has(g.address.trim().toLowerCase())) continue;
    const extId = `ext-snmp${g.sourceId}`;
    externalNodes.push({ id: extId, name: g.name, address: g.address, platform: '', mac: '', caps: '', description: '', host: false });
    snmp.push({ extId, sourceId: g.sourceId, name: g.name, role: g.role, ok: g.ok });
    if (g.role === 'gateway') internet.push({ extId, sourceId: g.sourceId, gateway: g.name, ok: g.ok, wan: g.wan });
  }

  // Cables to an SNMP switch that spanning tree proves and discovery couldn't
  // place (#729), unless one is already drawn, by discovery or by hand.
  const switchLinks: typeof graph.links = [];
  let switchTrunks: SwitchTrunk[];
  {
    const switches = snmp.flatMap((e) => {
      const g = snmpDevices.find((x) => x.sourceId === e.sourceId);
      return g ? [{ extId: e.extId, siteId: g.siteId, name: g.name, address: g.address, addresses: g.ownAddresses }] : [];
    });
    const siteOf = new Map(devices.map((d) => [d.id, d.site_id as number | null]));
    const rates = switches.length && upstreams.some((u) => u.confidence === 'external-upstream')
      ? new Map((await query<{ device_id: number; name: string; link_rate: string }>(
        `SELECT device_id, name, link_rate FROM interfaces WHERE link_rate IS NOT NULL AND device_id = ANY($1::int[])`, [devices.map((d) => d.id)])
        .catch(() => [])).map((r) => [`${r.device_id} ${r.name}`, rateMbps(r.link_rate)]))
      : new Map<string, number | null>();
    const proven = snmpSwitchLinks({
      switches, bridges, verdicts: upstreams, links: allLinks,
      siteOf: (id) => siteOf.get(id), rateOf: (id, port) => rates.get(`${id} ${port}`) ?? null,
    });
    const nodeOf = new Map(externalNodes.map((n) => [n.id, n]));
    // One SNMP switch behind another, unless that cable is drawn by hand.
    switchTrunks = proven.trunks.filter((t) => !handLinks.some((h) => h.a.kind === 'external' && h.b.kind === 'external'
      && [[h.a, h.b], [h.b, h.a]].some(([x, y]) => String(x.ref) === t.source && String(y.ref) === t.target)));
    for (const p of proven.links) {
      const node = nodeOf.get(p.extId);
      const sw = switches.find((x) => x.extId === p.extId)!;
      const drawn = graph.links.some((l) => l.from_device_id === p.deviceId && l.to_device_id == null && node
        && ((!!l.neighbor_mac && l.neighbor_mac === node.mac) || (!!l.neighbor_address && l.neighbor_address === node.address)))
        || handLinks.some((h) => [[h.a, h.b], [h.b, h.a]].some(([x, y]) =>
          x.kind === 'device' && Number(x.ref) === p.deviceId && y.kind === 'external' && String(y.ref) === p.extId));
      if (drawn) continue;
      // Ids below 2 and 3 million are OSPF's and tunnels' (ospfLinks, tunnelLinks).
      const id = -(4_000_000 + switchLinks.length);
      switchLinks.push({
        id, from_device_id: p.deviceId, from_interface: p.port, to_device_id: null, to_interface: null, external_id: p.extId,
        neighbor_address: sw.address, neighbor_identity: sw.name, neighbor_platform: null, neighbor_mac: null,
        stp_role: 'root', root_end: p.rootEnd, stp_state: 'forwarding', bridge_name: p.bridgeName,
        neighbor_caps: null, link_type: 'stp', discovered_by: null,
        from_device_name: devices.find((d) => d.id === p.deviceId)?.name ?? null, to_device_name: null,
      });
      // The device below hangs under the switch on the map.
      const up = p.rootEnd === 'from' ? upstreams.find((u) => u.deviceId === p.deviceId && u.bridgeName === p.bridgeName) : undefined;
      if (up) { up.viaLinkId = id; up.upstreamName = sw.name; }
    }
  }

  // UniFi devices (1.2): a neighbour discovery heard, an SNMP device's node,
  // or a node of their own; each linked to the UniFi device it uplinks to.
  const unifiDevices = await siteUnifiDevices(siteList(siteId)).catch(() => []);
  // An SNMP device's node is known by every address SNMP reads off it too.
  const snmpAddresses = new Map<string, string[]>();
  for (const e of snmp) {
    const g = snmpDevices.find((x) => x.sourceId === e.sourceId);
    if (g) snmpAddresses.set(e.extId, [...g.ownAddresses]);
  }
  const placement = placeUnifi(unifiDevices,
    externalNodes.map((n) => ({ id: n.id, address: n.address ?? '', mac: n.mac ?? '', addresses: snmpAddresses.get(n.id) })), managedAddresses);
  const unifiInternet = (extId: string, d: (typeof unifiDevices)[number]) => {
    if (d.role !== 'gateway' || internet.some((i) => i.extId === extId)) return;
    internet.push({ extId, unifiId: d.id, gateway: d.name, ok: d.online, wan: d.wans.map((w) => ({ iface: w, address: '', up: null, speedMbps: null, isp: null })) });
  };
  for (const [extId, d] of placement.placed) {
    const entry = snmp.find((x) => x.extId === extId);
    if (entry) entry.unifiId = d.id;
    else snmp.push({ extId, unifiId: d.id, name: d.name, role: d.role, ok: d.online, quiet: d.quiet });
    unifiInternet(extId, d);
  }
  for (const d of placement.own) {
    const extId = unifiNodeId(d.id);
    externalNodes.push({ id: extId, name: d.name, address: d.ip ?? '', platform: d.model ?? 'UniFi', mac: d.mac ?? '', caps: '', description: '', host: false });
    snmp.push({ extId, unifiId: d.id, name: d.name, role: d.role, ok: d.online, quiet: d.quiet });
    unifiInternet(extId, d);
  }

  // A site-scoped account sees only what's saved for its own part of the map:
  // others' arrangement, colors, hidden links and neighbour names name their
  // devices and neighbours (P1-7).
  let hidden = hiddenRows;
  let overrides = neighbourOverrides;
  if (isSiteScoped(req.user)) {
    const ext = new Set(externalNodes.map((n) => n.id));
    const keys = [...Object.keys(layout.positions), ...Object.keys(layout.anchors), ...Object.keys(layout.colors), ...hiddenRows.map((r) => r.edge_key)];
    const reach = await mapReach(siteId, ext, keys);
    const keep = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => keyInReach(k, reach)));
    layout.positions = keep(layout.positions);
    layout.anchors = keep(layout.anchors);
    layout.colors = keep(layout.colors);
    hidden = hiddenRows.filter((r) => keyInReach(r.edge_key, reach));
    overrides = Object.fromEntries(Object.entries(neighbourOverrides).filter(([k]) => ext.has(k)));
  }

  // Names for the computers in the links table (#750): what the map calls
  // them, then the client with that MAC. Not for a topology viewer (D85).
  const known = new Map<string, KnownNeighbor>(snmp.map((e) => [e.extId, { name: e.name, computer: false }]));
  for (const [extId, o] of Object.entries(overrides)) {
    known.set(extId, { name: o.name || known.get(extId)?.name || null, computer: o.kind ? o.kind === 'computer' : known.get(extId)?.computer ?? true });
  }
  const deviceSite = new Map(devices.map((d) => [d.id, d.site_id as number | null]));
  const hostClients = req.user?.topologyOnly ? [] : await clientsByMac(hostMacs(graph.links), siteId);
  const discoveredLinks = nameHosts(graph.links, hostClients, (id) => deviceSite.get(id), known);

  const body = {
    devices,
    bridges,
    upstreams,
    waysUp,
    stpDomains: stpDomains(bridges, allLinks),
    links: [...discoveredLinks, ...stpLinks, ...switchLinks, ...ospf.links, ...tunnelLinks],
    externalNodes,
    internet,
    snmp,
    unifiLinks: placement.links,
    switchTrunks,
    segConns: graph.segConns,
    ambiguous: graph.ambiguous,
    nodes,
    handLinks,
    layout,
    neighbourOverrides: overrides,
    hiddenLinks: hidden.map((r) => ({ key: r.edge_key, label: r.label, hiddenAt: r.hidden_at, hiddenBy: r.hidden_by_name })),
    ...(clients ? { clients } : {}),
  };
  // A topology viewer (D85) gets the map's shape, names and status only.
  res.json(req.user?.topologyOnly ? topologyForViewer(body) : body);
});

interface TopoNodeRow { id: number; site_id: number | null; name: string; kind: string; address: string | null; notes: string | null }

interface NodeMonitorRow { node_id: number; state: string; reason: string | null; last_ok_at: string | null; latency_ms: number | null }

const NODE_KINDS = ['modem', 'router', 'firewall', 'switch', 'ap', 'server', 'nas', 'printer', 'camera', 'phone', 'computer', 'cloud', 'other'];

/**
 * The clients with these MACs, one per site, named as the map names clients:
 * the name you gave it, its hostname, its maker. Offline ones too: the name is
 * still the computer's.
 */
async function clientsByMac(macs: string[], siteId: SiteScope): Promise<KnownClient[]> {
  if (macs.length === 0) return [];
  const scope = siteScopeByDevice(siteId, 'c.device_id');
  return query<KnownClient>(
    `SELECT LOWER(c.mac_address) AS mac, d.site_id,
            COALESCE(
              (array_agg(c.custom_name ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.custom_name, '') <> ''))[1],
              (array_agg(c.hostname ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.hostname, '') <> ''))[1],
              (array_agg(c.vendor ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.vendor, '') <> ''))[1]) AS name,
            (array_agg(c.ip_address ORDER BY ${currentIpOrder('c', 'd')}) FILTER (WHERE COALESCE(c.ip_address, '') <> ''))[1] AS address
       FROM clients c JOIN devices d ON d.id = c.device_id
      WHERE LOWER(c.mac_address) = ANY($1::text[]) ${scope ? `AND ${scope}` : ''}
      GROUP BY LOWER(c.mac_address), d.site_id`, [macs]).catch(() => []);
}

async function topologyClients(siteId: ReturnType<typeof activeSite>) {
  const scope = siteScopeByDevice(siteId, 'c.device_id');
  const [sightings, uplinkRows, infraRows, ports] = await Promise.all([
    query<ClientSighting>(
      // Not a managed device's own port, which the AP it's cabled to learns
      // on its uplink, as the Clients page leaves them out too (#514).
      // `pick` is the Clients page's order of a MAC's sightings, so the map
      // settles a tie the way that page does (#646).
      // A sighting with no VLAN takes the one the site's others agree on (#729).
      `WITH ${INFRA_PORTS_CTE}, ${CLIENT_NAMES_CTE}
       SELECT c.mac_address, c.device_id, c.interface_name, c.client_type, c.last_seen,
              c.hostname, c.custom_name, c.ip_address, c.vendor, COALESCE(c.vlan_id, cn.vlan_id) AS vlan_id, d.site_id,
              ROW_NUMBER() OVER (PARTITION BY UPPER(c.mac_address) ORDER BY ${CLIENT_SIGHTING_ORDER}) AS pick,
              ROW_NUMBER() OVER (PARTITION BY UPPER(c.mac_address), COALESCE(d.site_id, 0)
                                 ORDER BY (COALESCE(c.ip_address, '') = ''), ${currentIpOrder('c', 'd')}) AS ip_pick
         FROM ${CLIENT_SIGHTINGS} c JOIN devices d ON d.id = c.device_id
         LEFT JOIN client_names cn ON ${CLIENT_NAMES_JOIN('c', 'd')}
        WHERE c.active AND c.client_type <> 'vpn' AND NOT ${INFRA_MAC} ${scope ? `AND ${scope}` : ''}`
    ),
    // Ports facing a neighbour the manager doesn't manage: the client is behind it.
    query<{ from_device_id: number; from_interface: string; managed: boolean }>(
      `SELECT from_device_id, from_interface, (to_device_id IS NOT NULL) AS managed FROM topology_links
        WHERE from_interface IS NOT NULL`
    ),
    // Ports facing another managed device, as the Clients page counts them
    // (#646): both ends of a link, the bond a member port is in, and a
    // neighbour matched by address or name. Only the reporting end's own
    // port counted before, so a bond or a link only the far end reported
    // looked like an access port and won clients from the real one.
    query<{ device_id: number; port: string }>(`WITH ${INFRA_PORTS_CTE} SELECT device_id, port FROM infra_ports`),
    query<{ device_id: number; name: string; type: string | null; vlan_id: string | null }>(
      `SELECT device_id, name, type, config_json->>'vlan-id' AS vlan_id FROM interfaces`),
  ]);
  // Names for VLAN ids, per device: its VLAN interfaces, then its bridge VLAN entries (#296).
  const bridgeVlanNames = await query<{ device_id: number; vlan_id: number; name: string | null }>(
    `SELECT device_id, vlan_id, name FROM vlans WHERE name IS NOT NULL`).catch(() => []);
  const vlanNames = new Map<string, string>();
  for (const v of bridgeVlanNames) if (v.name) vlanNames.set(`${v.device_id}:${v.vlan_id}`, v.name);
  for (const p of ports) if (p.type === 'vlan' && p.vlan_id) vlanNames.set(`${p.device_id}:${p.vlan_id}`, p.name);
  const portKey = (r: { from_device_id: number; from_interface: string }) => `${r.from_device_id}:${r.from_interface.toLowerCase()}`;
  const uplinks = new Set([
    ...uplinkRows.filter((r) => r.managed).map(portKey),
    ...infraRows.map((r) => `${r.device_id}:${r.port.toLowerCase()}`),
  ]);
  const neighbourPorts = new Set(uplinkRows.filter((r) => !r.managed).map(portKey));
  const types = new Map(ports.filter((p) => p.type).map((p) => [`${p.device_id}:${p.name.toLowerCase()}`, p.type!]));
  const labelled = sightings.map((s) => ({ ...s, vlan: vlanLabel(s.device_id, s.interface_name, (s as { vlan_id?: number | null }).vlan_id ?? null, types, vlanNames) }));
  return clientAttachments(labelled, uplinks, types, neighbourPorts);
}

/** Write access to a node: operator or better in its site. */
function canWriteNode(req: Request, node: { site_id: number | null }): boolean {
  return !!req.user && roleAtLeast(roleInSite(req.user, node.site_id), 'operator');
}

function nodeFields(body: Record<string, unknown>): { name?: string; kind?: string; address?: string | null; notes?: string | null; error?: string } {
  const out: { name?: string; kind?: string; address?: string | null; notes?: string | null; error?: string } = {};
  if (body.name !== undefined) {
    const name = String(body.name ?? '').trim();
    if (!name) return { error: 'A name is required' };
    out.name = name.slice(0, 100);
  }
  if (body.kind !== undefined) {
    const kind = String(body.kind);
    if (!NODE_KINDS.includes(kind)) return { error: `kind must be one of ${NODE_KINDS.join(', ')}` };
    out.kind = kind;
  }
  if (body.address !== undefined) out.address = body.address ? String(body.address).trim().slice(0, 255) : null;
  if (body.notes !== undefined) out.notes = body.notes ? String(body.notes).slice(0, 2000) : null;
  return out;
}

// POST /api/topology/nodes — add a node the manager doesn't manage (#147)
router.post('/nodes', requireWrite, async (req, res) => {
  const target = targetSite(req);
  if (!target.ok) return res.status(target.status).json({ error: target.error });
  const f = nodeFields({ kind: 'other', ...req.body, name: req.body?.name ?? '' });
  if (f.error) return res.status(400).json({ error: f.error });
  const row = await queryOne<TopoNodeRow>(
    `INSERT INTO topology_nodes (site_id, name, kind, address, notes)
     VALUES (COALESCE($1::int, (SELECT id FROM sites ORDER BY is_default DESC, id LIMIT 1)), $2, $3, $4, $5)
     RETURNING id, site_id, name, kind, address, notes`,
    [target.siteId, f.name, f.kind, f.address ?? null, f.notes ?? null]
  );
  return res.status(201).json(row);
});

// PUT /api/topology/nodes/:id
router.put('/nodes/:id', requireWrite, async (req, res) => {
  const node = await queryOne<TopoNodeRow>(`SELECT * FROM topology_nodes WHERE id = $1`, [req.params.id]);
  if (!node || !canWriteNode(req, node)) return res.status(404).json({ error: 'Node not found' });
  const f = nodeFields(req.body ?? {});
  if (f.error) return res.status(400).json({ error: f.error });
  // A monitored node's address is what MikroMan pings (#708), so a new one has to be one this account may have pinged.
  if (isSiteScoped(req.user) && 'address' in f && f.address !== node.address
    && await queryOne(`SELECT 1 FROM monitor_targets WHERE node_id = $1 AND enabled`, [node.id])) {
    const refusal = await monitorAddressRefusal(f.address ?? null, node.site_id);
    if (refusal) return res.status(400).json({ error: refusal });
  }
  const row = await queryOne<TopoNodeRow>(
    `UPDATE topology_nodes SET name = COALESCE($2, name), kind = COALESCE($3, kind),
            address = CASE WHEN $6 THEN $4 ELSE address END, notes = CASE WHEN $7 THEN $5 ELSE notes END
      WHERE id = $1 RETURNING id, site_id, name, kind, address, notes`,
    [node.id, f.name ?? null, f.kind ?? null, f.address ?? null, f.notes ?? null, 'address' in f, 'notes' in f]
  );
  return res.json(row);
});

// DELETE /api/topology/nodes/:id — its links go with it
router.delete('/nodes/:id', requireWrite, async (req, res) => {
  const node = await queryOne<TopoNodeRow>(`SELECT * FROM topology_nodes WHERE id = $1`, [req.params.id]);
  if (!node || !canWriteNode(req, node)) return res.status(404).json({ error: 'Node not found' });
  await query(`DELETE FROM topology_nodes WHERE id = $1`, [node.id]);
  return res.json({ ok: true });
});

// ─── Links drawn by hand (#147) ─────────────────────────────────────────────
// Either end can be a managed device, one of your nodes, or a neighbour
// discovery saw but the manager doesn't manage.

type EndKind = 'device' | 'node' | 'external';
interface End { kind: EndKind; ref: string | number; name?: string | null }

interface HandLinkRow {
  id: number; site_id: number | null; label: string | null; a_port: string | null; b_port: string | null;
  a_device_id: number | null; a_node_id: number | null; a_external: string | null; a_external_name: string | null;
  b_device_id: number | null; b_node_id: number | null; b_external: string | null; b_external_name: string | null;
}

function endOf(r: HandLinkRow, side: 'a' | 'b'): End {
  const dev = r[`${side}_device_id`];
  const node = r[`${side}_node_id`];
  if (dev != null) return { kind: 'device', ref: dev };
  if (node != null) return { kind: 'node', ref: node };
  return { kind: 'external', ref: r[`${side}_external`] ?? '', name: r[`${side}_external_name`] };
}
const toHandLink = (r: HandLinkRow) => ({ id: r.id, label: r.label, aPort: r.a_port, bPort: r.b_port, a: endOf(r, 'a'), b: endOf(r, 'b') });

const EXTERNAL_REF = /^ext-[a-z0-9]{1,150}$/i;

/**
 * Check one end of a link and return the site it implies (null for a neighbour,
 * which belongs to no site), or an error.
 */
async function checkEnd(req: Request, raw: unknown): Promise<{ end: End; site: number | null } | { error: string; status: number }> {
  const e = raw as Partial<End> | undefined;
  if (!e || !['device', 'node', 'external'].includes(String(e.kind))) return { error: 'Each end needs a kind: device, node or external', status: 400 };
  if (e.kind === 'device') {
    const id = Number(e.ref);
    if (!Number.isInteger(id) || !req.user || !roleAtLeast(await roleOnDevice(req.user, id), 'operator')) return { error: 'Device not found', status: 404 };
    const d = await queryOne<{ site_id: number | null }>(`SELECT site_id FROM devices WHERE id = $1`, [id]);
    return { end: { kind: 'device', ref: id }, site: d?.site_id ?? null };
  }
  if (e.kind === 'node') {
    const node = await queryOne<TopoNodeRow>(`SELECT * FROM topology_nodes WHERE id = $1`, [Number(e.ref)]);
    if (!node || !canWriteNode(req, node)) return { error: 'Node not found', status: 404 };
    return { end: { kind: 'node', ref: node.id }, site: node.site_id };
  }
  const ref = String(e.ref ?? '');
  if (!EXTERNAL_REF.test(ref)) return { error: 'Not a neighbour on the map', status: 400 };
  return { end: { kind: 'external', ref, name: e.name ? String(e.name).slice(0, 255) : null }, site: null };
}

/** Write access to a link: operator or better in its site. */
function canWriteLink(req: Request, link: { site_id: number | null }): boolean {
  return !!req.user && roleAtLeast(roleInSite(req.user, link.site_id), 'operator');
}

async function createHandLink(req: Request, res: Response, rawA: unknown, rawB: unknown, label: unknown) {
  const a = await checkEnd(req, rawA);
  if ('error' in a) return res.status(a.status).json({ error: a.error });
  const b = await checkEnd(req, rawB);
  if ('error' in b) return res.status(b.status).json({ error: b.error });
  if (a.end.kind === b.end.kind && String(a.end.ref) === String(b.end.ref)) {
    return res.status(400).json({ error: 'A link needs two different ends' });
  }
  // The site of a managed end; a link between two neighbours joins the site in view.
  let site = a.site ?? b.site;
  if (site == null) {
    const t = targetSite(req);
    if (!t.ok) return res.status(t.status).json({ error: t.error });
    site = t.siteId;
  }
  const col = (e: End) => [
    e.kind === 'device' ? e.ref : null, e.kind === 'node' ? e.ref : null,
    e.kind === 'external' ? e.ref : null, e.kind === 'external' ? e.name ?? null : null,
  ];
  try {
    const row = await queryOne<HandLinkRow>(
      `INSERT INTO topology_hand_links
         (site_id, a_device_id, a_node_id, a_external, a_external_name, b_device_id, b_node_id, b_external, b_external_name, label)
       VALUES (COALESCE($1::int, (SELECT id FROM sites ORDER BY is_default DESC, id LIMIT 1)), $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [site, ...col(a.end), ...col(b.end), label ? String(label).slice(0, 100) : null]
    );
    return res.status(201).json(toHandLink(row!));
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Those two are already linked' });
    throw err;
  }
}

// POST /api/topology/hand-links { a: { kind, ref, name? }, b: { kind, ref, name? }, label? }
router.post('/hand-links', requireWrite, async (req, res) => {
  await createHandLink(req, res, req.body?.a, req.body?.b, req.body?.label);
});

// DELETE /api/topology/hand-links/:id
// PUT /api/topology/hand-links/:id { label?, a_port?, b_port? } — what's on
// each end of a link drawn by hand (#260). null clears a field.
router.put('/hand-links/:id', requireWrite, async (req, res) => {
  const row = await queryOne<HandLinkRow>(`SELECT * FROM topology_hand_links WHERE id = $1`, [req.params.id]);
  if (!row || !canWriteLink(req, row)) return res.status(404).json({ error: 'Link not found' });
  const field = (k: string, max: number): string | null | undefined => {
    if (!(k in (req.body ?? {}))) return undefined;
    const v = req.body[k];
    return v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max);
  };
  const label = field('label', 100);
  const aPort = field('a_port', 64);
  const bPort = field('b_port', 64);
  const updated = await queryOne<HandLinkRow>(
    `UPDATE topology_hand_links SET
       label  = CASE WHEN $2 THEN $3 ELSE label END,
       a_port = CASE WHEN $4 THEN $5 ELSE a_port END,
       b_port = CASE WHEN $6 THEN $7 ELSE b_port END
     WHERE id = $1 RETURNING *`,
    [row.id, label !== undefined, label ?? null, aPort !== undefined, aPort ?? null, bPort !== undefined, bPort ?? null]);
  return res.json(toHandLink(updated!));
});

router.delete('/hand-links/:id', requireWrite, async (req, res) => {
  const row = await queryOne<HandLinkRow>(`SELECT * FROM topology_hand_links WHERE id = $1`, [req.params.id]);
  if (!row || !canWriteLink(req, row)) return res.status(404).json({ error: 'Link not found' });
  await query(`DELETE FROM topology_hand_links WHERE id = $1`, [row.id]);
  return res.json({ ok: true });
});

// POST /api/topology/discover
router.post('/discover', requireWrite, async (req, res) => {
  // Only the devices in view: a site-scoped account can't trigger polls of other sites (P1-7).
  const scope = siteScopeDevices(writableScope(req));
  const devices = await query<{ id: number }>(`SELECT id FROM devices WHERE status='online' AND NOT ssh_only ${scope ? `AND ${scope}` : ''}`);
  if (pollerService) {
    for (const d of devices) {
      await pollerService.scheduleDeviceSync(d.id, 'slow');
    }
  }
  res.json({ message: `Discovery triggered for ${devices.length} device(s)` });
});

// ─── The arrangement of the map (#147) ──────────────────────────────────────

/**
 * A map key: up to 400 characters, none of them control characters. A VLAN
 * chip's id carries the VLAN's name ("clients-8:vlan:VLAN 10 · guests"), and
 * a narrower pattern refused every save made with one on screen (#644).
 */
const LAYOUT_KEY = { test: (k: string) => k.length >= 1 && k.length <= 400 && !/\p{Cc}/u.test(k) };
const HANDLES = new Set(['t', 'b', 'l', 'r']);
const MAX_LAYOUT_ENTRIES = 20_000;

// PUT /api/topology/layout { positions?: { key: {x, y} }, anchors?: { key: {sourceHandle, targetHandle} | null } }
// Merged into what is saved: keys not sent are left alone.
router.put('/layout', requireWrite, async (req, res) => {
  const positions = (req.body?.positions ?? {}) as Record<string, { x?: unknown; y?: unknown }>;
  const anchors = (req.body?.anchors ?? {}) as Record<string, { sourceHandle?: unknown; targetHandle?: unknown } | null>;
  const colors = (req.body?.colors ?? {}) as Record<string, unknown>;
  const pos = Object.entries(positions);
  const anc = Object.entries(anchors);
  const col = Object.entries(colors);
  if (pos.length + anc.length + col.length > MAX_LAYOUT_ENTRIES) return res.status(400).json({ error: 'Too many entries' });
  if (await refuseKeysOutOfReach(req, res, [...pos, ...anc, ...col].map(([k]) => k))) return;
  for (const [k, v] of col) {
    if (!LAYOUT_KEY.test(k) || (v !== null && !/^#[0-9a-f]{6}$/i.test(String(v)))) {
      return res.status(400).json({ error: 'A color is #rrggbb, or null for the default' });
    }
  }
  const keys: string[] = []; const xs: number[] = []; const ys: number[] = [];
  for (const [k, v] of pos) {
    const x = Number(v?.x); const y = Number(v?.y);
    if (!LAYOUT_KEY.test(k) || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) {
      return res.status(400).json({ error: `Bad position for ${k.slice(0, 60)}` });
    }
    // The column holds 200: a longer key (a VLAN chip with a very long name)
    // isn't kept, rather than the whole arrangement being refused.
    if (k.length > 200) continue;
    keys.push(k); xs.push(x); ys.push(y);
  }
  const setKeys: string[] = []; const srcs: (string | null)[] = []; const tgts: (string | null)[] = []; const clear: string[] = [];
  for (const [k, v] of anc) {
    if (!LAYOUT_KEY.test(k)) return res.status(400).json({ error: `Bad link id ${k.slice(0, 60)}` });
    if (v === null) { clear.push(k); continue; }
    const s = v.sourceHandle == null ? null : String(v.sourceHandle);
    const t = v.targetHandle == null ? null : String(v.targetHandle);
    if ((s && !HANDLES.has(s)) || (t && !HANDLES.has(t))) return res.status(400).json({ error: 'A handle is t, b, l or r' });
    setKeys.push(k); srcs.push(s); tgts.push(t);
  }
  if (keys.length) {
    await query(
      `INSERT INTO topology_positions (node_key, x, y, updated_at)
       SELECT * , NOW() FROM unnest($1::text[], $2::float8[], $3::float8[])
       ON CONFLICT (node_key) DO UPDATE SET x = EXCLUDED.x, y = EXCLUDED.y, updated_at = NOW()`,
      [keys, xs, ys]);
  }
  if (setKeys.length) {
    await query(
      `INSERT INTO topology_edge_anchors (edge_key, source_handle, target_handle, updated_at)
       SELECT *, NOW() FROM unnest($1::text[], $2::text[], $3::text[])
       ON CONFLICT (edge_key) DO UPDATE SET source_handle = EXCLUDED.source_handle, target_handle = EXCLUDED.target_handle, updated_at = NOW()`,
      [setKeys, srcs, tgts]);
  }
  // Clearing sides keeps a color, and the other way round: one row holds both.
  if (clear.length) await query(`UPDATE topology_edge_anchors SET source_handle = NULL, target_handle = NULL, updated_at = NOW() WHERE edge_key = ANY($1::text[])`, [clear]);
  if (col.length) {
    await query(
      `INSERT INTO topology_edge_anchors (edge_key, color, updated_at)
       SELECT k, c, NOW() FROM unnest($1::text[], $2::text[]) AS t(k, c)
       ON CONFLICT (edge_key) DO UPDATE SET color = EXCLUDED.color, updated_at = NOW()`,
      [col.map(([k]) => k), col.map(([, v]) => (v === null ? null : String(v).toLowerCase()))]);
  }
  await query(`DELETE FROM topology_edge_anchors WHERE source_handle IS NULL AND target_handle IS NULL AND color IS NULL`);
  return res.json({ ok: true, positions: keys.length, anchors: setKeys.length + clear.length, colors: col.length });
});

// POST /api/topology/layout/reset { keys: [...], edges: [...] } — forget the
// arrangement of what's in view, so it is laid out automatically again.
router.post('/layout/reset', requireWrite, async (req, res) => {
  const keys = Array.isArray(req.body?.keys) ? (req.body.keys as unknown[]).map(String).filter((k) => LAYOUT_KEY.test(k)) : [];
  const edges = Array.isArray(req.body?.edges) ? (req.body.edges as unknown[]).map(String).filter((k) => LAYOUT_KEY.test(k)) : [];
  if (await refuseKeysOutOfReach(req, res, [...keys, ...edges].slice(0, MAX_LAYOUT_ENTRIES * 2))) return;
  if (keys.length) await query(`DELETE FROM topology_positions WHERE node_key = ANY($1::text[])`, [keys.slice(0, MAX_LAYOUT_ENTRIES)]);
  // The sides links attach at; a color someone chose is kept (#260).
  if (edges.length) {
    await query(`UPDATE topology_edge_anchors SET source_handle = NULL, target_handle = NULL WHERE edge_key = ANY($1::text[])`, [edges.slice(0, MAX_LAYOUT_ENTRIES)]);
    await query(`DELETE FROM topology_edge_anchors WHERE source_handle IS NULL AND target_handle IS NULL AND color IS NULL`);
  }
  return res.json({ ok: true });
});

// PUT /api/topology/neighbours/:extId { name?, kind? } — what a neighbour
// discovery found really is (#260): a PC it labelled a switch, say. null
// (or nothing set) goes back to what discovery says.
const NEIGHBOUR_KINDS = new Set(['modem', 'cloud', 'router', 'firewall', 'switch', 'ap', 'server', 'nas', 'printer', 'camera', 'phone', 'computer', 'other']);
router.put('/neighbours/:extId', requireWrite, async (req, res) => {
  const extId = req.params.extId;
  if (!EXTERNAL_REF.test(extId)) return res.status(400).json({ error: 'Not a neighbour id' });
  const name = req.body?.name == null || String(req.body.name).trim() === '' ? null : String(req.body.name).trim().slice(0, 255);
  const kind = req.body?.kind == null || req.body.kind === '' ? null : String(req.body.kind);
  if (kind !== null && !NEIGHBOUR_KINDS.has(kind)) return res.status(400).json({ error: 'Unknown type' });
  // A site-limited account names only neighbours on its own part of the map,
  // where it can change things: the name shows on every site's map (P1-7).
  if (isSiteScoped(req.user) && !(await neighboursIn(writableScope(req))).has(extId)) {
    return res.status(403).json({ error: "That neighbour isn't on the part of the map you can change." });
  }
  if (name === null && kind === null) {
    await query(`DELETE FROM topology_neighbour_overrides WHERE ext_id = $1`, [extId]);
  } else {
    await query(
      `INSERT INTO topology_neighbour_overrides (ext_id, name, kind) VALUES ($1, $2, $3)
       ON CONFLICT (ext_id) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, updated_at = NOW()`,
      [extId, name, kind]);
  }
  return res.json({ ok: true, name, kind });
});

// POST /api/topology/hidden-links { key, label? } — hide a discovered link
// (discussion #85). DELETE ?key= shows it again.
router.post('/hidden-links', requireWrite, async (req, res) => {
  const key = String(req.body?.key ?? '');
  if (!LAYOUT_KEY.test(key) || !key.startsWith('cable:')) return res.status(400).json({ error: 'key must be a discovered link id' });
  if (await refuseKeysOutOfReach(req, res, [key])) return;
  const label = req.body?.label == null ? null : String(req.body.label).slice(0, 300);
  await query(
    `INSERT INTO topology_hidden_links (edge_key, label, hidden_by) VALUES ($1, $2, $3)
     ON CONFLICT (edge_key) DO UPDATE SET label = COALESCE(EXCLUDED.label, topology_hidden_links.label)`,
    [key, label, req.user?.userId ?? null]);
  return res.json({ ok: true });
});

router.delete('/hidden-links', requireWrite, async (req, res) => {
  const key = String(req.query.key ?? '');
  if (!LAYOUT_KEY.test(key)) return res.status(400).json({ error: 'key must be a discovered link id' });
  if (await refuseKeysOutOfReach(req, res, [key])) return;
  await query(`DELETE FROM topology_hidden_links WHERE edge_key = $1`, [key]);
  return res.json({ ok: true });
});

// POST /api/topology/manual-links { from_device_id, to_device_id, label? } — the
// older form, for scripts: a hand-drawn link between two managed devices.
router.post('/manual-links', requireWrite, async (req, res) => {
  const { from_device_id, to_device_id, label } = req.body as { from_device_id?: number; to_device_id?: number; label?: string };
  if (!from_device_id || !to_device_id) return res.status(400).json({ error: 'from_device_id and to_device_id are required' });
  await createHandLink(req, res, { kind: 'device', ref: from_device_id }, { kind: 'device', ref: to_device_id }, label);
});

// DELETE /api/topology/manual-links/:id — the same as DELETE /hand-links/:id
router.delete('/manual-links/:id', requireWrite, async (req, res) => {
  const row = await queryOne<HandLinkRow>(`SELECT * FROM topology_hand_links WHERE id = $1`, [req.params.id]);
  if (!row || !canWriteLink(req, row)) return res.status(404).json({ error: 'Link not found' });
  await query(`DELETE FROM topology_hand_links WHERE id = $1`, [row.id]);
  return res.json({ ok: true });
});

export default router;
