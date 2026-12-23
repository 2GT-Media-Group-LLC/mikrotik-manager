/**
 * Management-path model — what the manager's reachability to a device actually
 * depends on.
 *
 * RouterOS performs no cross-object validation: it will happily accept a VLAN,
 * bridge or address change that strands its own CPU port, and MikroTik's official
 * advice for the most common case is "configure VLAN filtering while using a serial
 * console". This module derives, from live device state, the chain of objects the
 * management session rides on, so a change can be checked against it beforehand.
 *
 * Two things make the result precise rather than merely conservative:
 *
 *  - The manager's source IP *as the device sees it* is read from the device's own
 *    connection tracking (the live API session shows up there), instead of being
 *    treated as unknowable behind NAT.
 *  - The ingress port is taken from the bridge host (FDB) table — the port where
 *    the relevant MAC is actually learned — rather than guessed from topology.
 *
 * Capture and resolution are deliberately separate so resolution stays a pure
 * function over a snapshot and can be unit-tested against fixtures.
 */
import type { WifiSnapshot } from '../../utils/wifiHealth';
import { readApiConnections, readCoveringRoutes } from './targetedReads';
import { isIP } from 'net';
import { RouterOSClient } from '../mikrotik/RouterOSClient';
import { usesApiTls } from '../../utils/apiTls';
import { decrypt } from '../../utils/crypto';
import { expandVlanIds } from '../../utils/vlan';
import type { GuardDevice } from './ChangeGuard';
import { referencedAddressLists } from './firewallPath';
import { routeOf } from '../jumpHosts';

// Re-exported so the analysis modules keep importing VLAN handling from the path
// model they reason about, while the collector shares the same implementation.
export { expandVlanIds };

export type RosRow = Record<string, string>;

export interface DeviceSnapshot {
  addresses: RosRow[];
  interfaces: RosRow[];
  vlanInterfaces: RosRow[];
  bridges: RosRow[];
  bridgePorts: RosRow[];
  bridgeVlans: RosRow[];
  /** Bonding interfaces with their slave lists; used by the config audit. */
  bonds: RosRow[];
  routes: RosRow[];
  arp: RosRow[];
  bridgeHosts: RosRow[];
  services: RosRow[];
  firewallFilter: RosRow[];
  /** TCP connections to the management port; reveals the manager's apparent IP. */
  mgmtConnections: RosRow[];
  /**
   * Entries of the address lists the filter rules name. Optional so older
   * fixtures and callers still type-check; absent means none were read.
   */
  addressLists?: RosRow[];
  /** Lists whose entries were read in full. Any other list is treated as unknown. */
  addressListsRead?: string[];
  interfaceLists?: RosRow[];
  interfaceListMembers?: RosRow[];
  /** The capture connection's own local port, to pick the manager out of conntrack. */
  managerLocalPort?: number | null;
  /** /system/device-mode; absent where unreadable (RouterOS 6, older 7) (#230). */
  deviceMode?: RosRow | null;
  /** /interface/ethernet/switch: the switch chip(s) and their L3 offload setting (#254). */
  switches?: RosRow[];
  /** /ip/vrf: VRF name (its routing table) and the interfaces placed in it. */
  vrfs?: RosRow[];
  /** RouterOS 6 /ip/route/vrf rows, for the configuration audit. */
  v6Vrfs?: RosRow[];
  /** False when /ip/vrf could not be read, so a VRF-bound path can't be confirmed. */
  vrfsRead?: boolean;
  /** Access point state for Config Health (wifi package); absent unless asked for, null without one. */
  wifi?: WifiSnapshot | null;
}

export type HopKind = 'address' | 'vlan-interface' | 'bridge' | 'bond' | 'port';

export interface PathHop {
  kind: HopKind;
  name: string;
  /** Why this object is on the management path — surfaced verbatim in the UI. */
  reason: string;
}

/** One VLAN interface on the management path, as it is now. */
export interface VlanLink {
  name: string;
  vlanId: string;
  parent: string;
}

export interface ManagementPath {
  mgmtIp: string;
  /** Interface that owns the management address. */
  mgmtInterface: string | null;
  /** Bridge in the path, if the management interface is (or sits on) one. */
  bridge: string | null;
  bridgeVlanFiltering: boolean;
  /** VLAN the management traffic rides in, when VLAN-aware. */
  mgmtVlanId: number | null;
  /** True when management arrives tagged (an /interface/vlan), false when untagged. */
  taggedManagement: boolean;
  /** Port the manager's traffic actually enters on. */
  ingressPort: string | null;
  /**
   * How the ingress port was determined:
   *  fdb            — the manager's own next-hop MAC, observed in the forwarding table
   *  fdb-default-gw — the default gateway's MAC in the forwarding table (used when the
   *                   manager's address isn't observable; correct whenever it is off-subnet)
   *  inferred       — from ARP alone, not confirmed by the forwarding table
   *  unknown        — could not be determined; callers must fall back to conservative checks
   */
  ingressPortSource: 'fdb' | 'fdb-default-gw' | 'inferred' | 'unknown';
  /** Manager's source address as the device sees it (may be a NAT gateway). */
  managerIp: string | null;
  /** Bond backing the ingress port, if any. */
  ingressBond: string | null;
  /**
   * Physical parent of a management VLAN interface that isn't on a bridge
   * (e.g. ether1 under vlan10). Disabling it cuts management as surely as
   * disabling the VLAN interface.
   */
  mgmtParent: string | null;
  /**
   * Whether management frames arrive tagged on the ingress port. Usually the
   * same as taggedManagement, but a VLAN interface on the bridge can be reached
   * through an access port whose PVID is that VLAN: tagged at the CPU,
   * untagged on the wire (outside review P2-7).
   */
  ingressTagged: boolean;
  /** Gateway the device uses to reach the manager, when the manager is off-subnet. */
  managerGateway: string | null;
  /**
   * The /interface/vlan entries management rides through, the management
   * interface first, then the VLAN it is stacked on (Q-in-Q), and so on (#309).
   * A new VLAN ID or parent on any of them moves management off the wire it
   * arrives on, though every interface still exists and is enabled.
   */
  vlanChain?: VlanLink[];
  /**
   * Routing table the management session is carried in: the API service's `vrf`
   * (or, failing that, the VRF its interface sits in). `main` for a device
   * without VRFs. Route changes in any other table don't touch management.
   */
  mgmtTable: string;
  /** False when the table could not be pinned down; route checks then report uncertain. */
  mgmtTableCertain: boolean;
  hops: PathHop[];
  /** Things we could not determine; callers should degrade to conservative checks. */
  warnings: string[];
}

const empty = (): RosRow[] => [];

/** Above this, an address list is treated as unknown rather than read. */
const ADDRESS_LIST_READ_TIMEOUT_MS = 10_000;

/**
 * Read everything the analysis needs in one pass. All over the API — no SSH.
 *
 * A read that fails throws, so the analysis fails and the change then requires
 * auto-revert. Treating a failed read as an empty table produced an empty model
 * and a confident "safe" (outside review P2-7). Connection tracking is the one
 * exception: it is often switched off, and the model copes without it.
 */
export async function captureSnapshot(
  device: GuardDevice,
  session?: RouterOSClient,
  /** wifi: also read the access point state, for Config Health only (it costs a read per radio). */
  opts: { wifi?: boolean } = {},
): Promise<DeviceSnapshot> {
  // A session already open (the poller's kept one, #461) is used as it is and
  // left open; otherwise one is opened for this read and closed after it.
  const client = session ?? new RouterOSClient(
    device.ip_address,
    device.api_port,
    device.api_username,
    decrypt(device.api_password_encrypted),
    15_000,
    30_000,
    usesApiTls(device),
    routeOf(device),
  );
  try {
    if (!session) await client.connect();
    const run = (cmd: string, params: Record<string, string> = {}) => client.execute(cmd, params);
    const optional = (cmd: string, params: Record<string, string> = {}) =>
      client.execute(cmd, params).catch(empty);

    const [
      addresses, interfaces, vlanInterfaces, bridges, bridgePorts,
      bridgeVlans, bonds, arp, bridgeHosts, services, firewallFilter,
      interfaceLists, interfaceListMembers, deviceModeRows, switches, resourceRows,
    ] = await Promise.all([
      run('/ip/address/print', { detail: '' }),
      run('/interface/print', { detail: '' }),
      run('/interface/vlan/print', { detail: '' }),
      run('/interface/bridge/print', { detail: '' }),
      run('/interface/bridge/port/print', { detail: '' }),
      run('/interface/bridge/vlan/print', { detail: '' }),
      run('/interface/bonding/print', { detail: '' }),
      run('/ip/arp/print'),
      run('/interface/bridge/host/print'),
      run('/ip/service/print'),
      run('/ip/firewall/filter/print', { detail: '' }),
      run('/interface/list/print'),
      run('/interface/list/member/print'),
      optional('/system/device-mode/print'),
      optional('/interface/ethernet/switch/print'),
      optional('/system/resource/print'),
    ]);
    let vrfs: RosRow[] = [];
    let v6Vrfs: RosRow[] | undefined;
    let vrfsRead = false;
    if (/^6\./.test(resourceRows[0]?.['version'] || '')) {
      try { v6Vrfs = await client.execute('/ip/route/vrf/print', { detail: '' }); }
      catch { /* An unread legacy VRF table remains unknown to the audit. */ }
    } else {
      try {
        vrfs = await client.execute('/ip/vrf/print', { detail: '' });
        vrfsRead = true;
      } catch { /* An unread VRF table remains unknown to the audit. */ }
    }

    // Only the manager's connection, and only the routes that could carry
    // traffic back to it, never the whole tables: a BGP router has hundreds of
    // thousands of routes, and reading them all timed out (#313). Connection
    // tracking may be off; the model copes without it. A failed route read
    // throws, like any other read here.
    const mgmtConnections = await readApiConnections(client, client.remoteAddress || device.ip_address, device.api_port)
      .catch(() => [] as RosRow[]);
    const managerIp = managerIpFromConntrack(
      { mgmtConnections, managerLocalPort: client.localPort } as unknown as DeviceSnapshot, device.api_port);
    const routes = await readCoveringRoutes(client, managerIp && ipToInt(managerIp) !== null ? managerIp : null);

    // Only the lists the filter names, each on its own and time-boxed: a
    // router can carry a blocklist of many thousands of entries, and one that
    // can't be read in time is simply treated as unknown.
    const addressLists: RosRow[] = [];
    const addressListsRead: string[] = [];
    for (const list of referencedAddressLists(firewallFilter)) {
      try {
        const rows = await client.execute(
          '/ip/firewall/address-list/print',
          { '.proplist': '.id,list,address,disabled' },
          [`?list=${list}`],
          { timeoutMs: ADDRESS_LIST_READ_TIMEOUT_MS },
        );
        addressLists.push(...rows);
        addressListsRead.push(list);
      } catch { /* left unread: rules using it evaluate as "maybe" */ }
    }

    const wifi = opts.wifi ? await readWifi(client) : undefined;

    return {
      addresses, interfaces, vlanInterfaces, bridges, bridgePorts,
      bridgeVlans, bonds, routes, arp, bridgeHosts, services, firewallFilter, mgmtConnections,
      addressLists, addressListsRead, interfaceLists, interfaceListMembers,
      managerLocalPort: client.localPort,
      deviceMode: deviceModeRows[0] ?? null,
      switches,
      vrfs,
      v6Vrfs,
      vrfsRead,
      ...(wifi !== undefined ? { wifi } : {}),
    };
  } finally {
    if (!session) client.disconnect();
  }
}

/**
 * The access point state Config Health's Wi-Fi checks need, or null on a
 * device without the wifi package. Each radio's channel comes from its
 * monitor: /interface/wifi/radio lists the channels it may use, not the one
 * it's on.
 */
async function readWifi(client: RouterOSClient): Promise<WifiSnapshot | null> {
  let interfaces: RosRow[];
  try { interfaces = await client.execute('/interface/wifi/print', { detail: '' }); }
  catch { return null; }
  if (!interfaces.length) return null;
  const on = async (menu: string) => {
    const rows = await client.execute(menu).catch(() => [] as RosRow[]);
    return rows.some((r) => r['enabled'] === 'true' || r['enabled'] === 'yes');
  };
  const [controller, cap] = await Promise.all([on('/interface/wifi/capsman/print'), on('/interface/wifi/cap/print')]);
  const monitors: Record<string, RosRow> = {};
  for (const r of interfaces) {
    if (r['master'] !== 'true' || r['disabled'] === 'true' || !r['name']) continue;
    const row = (await client.execute('/interface/wifi/monitor', { numbers: r['name'], once: '' }).catch(() => [] as RosRow[]))[0];
    if (row) monitors[r['name']] = row;
  }
  return { interfaces, monitors, capsman: controller || cap };
}

// ─── helpers ──────────────────────────────────────────────────────────────────

const stripCidr = (addr: string): string => (addr || '').split('/')[0].trim();
const isTrue = (v: string | undefined): boolean => v === 'true' || v === 'yes';
const csv = (v: string | undefined): string[] =>
  (v || '').split(',').map((s) => s.trim()).filter(Boolean);

/** The bridge is known, and its VLAN filtering is off. */
export function filteringOff(snap: DeviceSnapshot, bridge: string): boolean {
  const row = snap.bridges.find((b) => b['name'] === bridge);
  return !!row && !isTrue(row['vlan-filtering']);
}

/**
 * Effective membership for a VLAN on a bridge. RouterOS exposes `current-tagged`
 * / `current-untagged`, which include dynamically-added ports (notably the PVID-
 * derived untagged entries); those reflect what the switch is really enforcing, so
 * they win over the statically configured lists when present.
 *
 * With VLAN filtering off the switch enforces nothing, and RouterOS prints
 * `current-*` empty (or, on 7.25, what they last were), so there the configured
 * lists are the membership (#704).
 */
export function vlanMembership(
  snap: DeviceSnapshot,
  bridge: string,
  vlanId: number
): {
  tagged: string[];
  untagged: string[];
  found: boolean;
  /** Membership contributed by operator-configured (static) rows only. */
  untaggedStatic: string[];
  taggedStatic: string[];
} {
  const tagged = new Set<string>();
  const untagged = new Set<string>();
  const taggedStatic = new Set<string>();
  const untaggedStatic = new Set<string>();
  let found = false;
  const off = filteringOff(snap, bridge);

  for (const row of snap.bridgeVlans) {
    if (row['bridge'] !== bridge) continue;
    if (!expandVlanIds(row['vlan-ids']).includes(vlanId)) continue;
    found = true;
    const t = !off && row['current-tagged'] !== undefined ? row['current-tagged'] : row['tagged'];
    const u = !off && row['current-untagged'] !== undefined ? row['current-untagged'] : row['untagged'];
    const isDynamic = isTrue(row['dynamic']);
    for (const p of csv(t)) { tagged.add(p); if (!isDynamic) taggedStatic.add(p); }
    for (const p of csv(u)) { untagged.add(p); if (!isDynamic) untaggedStatic.add(p); }
  }
  return {
    tagged: [...tagged],
    untagged: [...untagged],
    found,
    taggedStatic: [...taggedStatic],
    untaggedStatic: [...untaggedStatic],
  };
}

export const MAIN_TABLE = 'main';

/** Routing table a route lives in; RouterOS 6 rows and fixtures leave it blank (main). */
export function routeTable(r: RosRow): string {
  return (r['routing-table'] || '').trim() || MAIN_TABLE;
}

/**
 * An active route in `table` (default main): one the device can select for
 * forwarding traffic in that table. A route in another table never carries the
 * management session, so it doesn't count either way.
 */
export function routeActive(r: RosRow, table: string = MAIN_TABLE): boolean {
  if (isTrue(r['disabled']) || r['active'] === 'false') return false;
  return routeTable(r) === (table || MAIN_TABLE);
}

/** A route that wins selection but throws traffic away rather than forwarding it. */
export function routeDiscards(r: RosRow): boolean {
  return isBlackhole(r) || /^(blackhole|unreachable|prohibit)$/.test(r['type'] || '');
}

/**
 * RouterOS 7 marks a blackhole route with an empty `blackhole` property
 * (`blackhole=""`) and leaves it off every other route, so "present" is the
 * test, not "true". Older builds and our fixtures say `true`.
 */
export function isBlackhole(r: RosRow): boolean {
  const v = r['blackhole'];
  return v !== undefined && v !== 'false' && v !== 'no';
}

/** Can this route carry the manager's traffic? */
export function routeUsable(r: RosRow, table: string = MAIN_TABLE): boolean {
  return routeActive(r, table) && !routeDiscards(r);
}

/** Gateway address with an interface (`%if`) or table (`@vrf`) qualifier removed. */
export function bareGateway(gw: string | undefined): string {
  return (gw || '').split(/[%@]/)[0].trim();
}

/**
 * Longest-prefix match (then lowest distance) in `table`: the route the device
 * would use for `ip`. Discard routes take part in the selection, because that is
 * what the device does: a covering blackhole beats a default route, and the
 * caller must treat a winning discard as no way back (`routeDiscards`).
 */
export function routeFor(snap: DeviceSnapshot, ip: string, table: string = MAIN_TABLE): RosRow | null {
  let best: RosRow | null = null;
  let bestLen = -1;
  let bestDist = Infinity;
  for (const r of snap.routes) {
    if (!routeActive(r, table)) continue;
    const dst = r['dst-address'] || '';
    const [net, lenStr] = dst.split('/');
    const len = parseInt(lenStr ?? '32', 10);
    if (isNaN(len)) continue;
    if (len === 0 || inNetwork(ip, net, len)) {
      const dist = parseInt(r['distance'] || '', 10);
      const d = isNaN(dist) ? 255 : dist;
      if (len > bestLen || (len === bestLen && d < bestDist)) { best = r; bestLen = len; bestDist = d; }
    }
  }
  return best;
}

/**
 * Which routing table the management session uses. The API (or API-SSL) service
 * listening on the device's API port carries a `vrf`; where that is the default
 * the VRF that holds the management interface decides. Pure over the snapshot.
 */
export function resolveMgmtTable(
  snap: DeviceSnapshot,
  apiPort: number,
  mgmtInterfaces: (string | null)[],
): { table: string; certain: boolean; note: string | null } {
  const svc = snap.services.find(
    (x) => /^api(-ssl)?$/.test(x['name'] || '') && !isTrue(x['disabled']) && parseInt(x['port'] || '', 10) === apiPort
  );
  const svcVrf = (svc?.['vrf'] || '').trim();
  const ifaces = new Set(mgmtInterfaces.filter((x): x is string => !!x));
  const ifaceVrf = (snap.vrfs ?? []).find((v) => csv(v['interfaces']).some((i) => ifaces.has(i)))?.['name']?.trim() || '';

  if (svcVrf && svcVrf !== MAIN_TABLE) {
    const known = snap.vrfsRead !== false;
    if (ifaceVrf && ifaceVrf !== svcVrf) {
      return { table: svcVrf, certain: false, note: `The API service is bound to VRF ${svcVrf} but ${[...ifaces].join('/')} is in VRF ${ifaceVrf}; the table management uses is ambiguous.` };
    }
    if (!known) return { table: svcVrf, certain: false, note: `The API service is bound to VRF ${svcVrf}, but /ip/vrf could not be read to confirm it.` };
    return { table: svcVrf, certain: true, note: null };
  }
  if (ifaceVrf && ifaceVrf !== MAIN_TABLE) return { table: ifaceVrf, certain: true, note: null };
  return { table: MAIN_TABLE, certain: true, note: null };
}

function ipToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function inNetwork(ip: string, net: string, prefixLen: number): boolean {
  const a = ipToInt(ip);
  const b = ipToInt(net);
  if (a === null || b === null) return false;
  if (prefixLen <= 0) return true;
  const mask = prefixLen >= 32 ? 0xffffffff : ((0xffffffff << (32 - prefixLen)) >>> 0);
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

/**
 * The manager's address as the device sees it, taken from connection tracking on
 * the management port. Returns null when conntrack is unavailable.
 */
export function managerIpFromConntrack(snap: DeviceSnapshot, apiPort: number): string | null {
  const sources = apiConnectionSources(snap, apiPort);
  // The manager's own session, by its source port, when NAT kept it.
  if (snap.managerLocalPort) {
    const own = sources.find((c) => c.port === snap.managerLocalPort);
    if (own) return own.ip;
  }
  // Otherwise only when every connection comes from one address. Taking the
  // first one let a monitoring tool that connected first stand in for the
  // manager, and the whole path was then worked out for the wrong host (P2-7).
  const ips = new Set(sources.map((c) => c.ip));
  return ips.size === 1 ? [...ips][0] : null;
}

/** Source address and port of every TCP connection to the API port. */
export function apiConnectionSources(snap: DeviceSnapshot, apiPort: number): { ip: string; port: number }[] {
  const out: { ip: string; port: number }[] = [];
  for (const c of snap.mgmtConnections) {
    if ((c['protocol'] || '').toLowerCase() !== 'tcp') continue;
    // RouterOS 7.24 gives the ports their own fields (src-port, dst-port) and
    // leaves the address bare, IPv4 and IPv6 alike; older versions wrote
    // "address:port". Read the field when it's there, the suffix otherwise.
    const dst = splitHostPort(c['dst-address'] || '');
    const dstPort = c['dst-port'] ? parseInt(c['dst-port'], 10) : dst.port;
    if (dstPort !== apiPort) continue;
    const src = splitHostPort(c['src-address'] || '');
    if (src.ip) out.push({ ip: src.ip, port: c['src-port'] ? parseInt(c['src-port'], 10) : src.port });
  }
  return out;
}

/**
 * An address, and the port when it's written on, from the connection table:
 * "10.0.0.1:443" (older RouterOS), a bare address (7.24, which has separate
 * port fields), or "[fd00::1]:443" / "fd00::1.443". Splitting on ":" turned
 * every IPv6 address into garbage (#205).
 */
export function splitHostPort(v: string): { ip: string; port: number } {
  const s = v.trim();
  const portOf = (p: string): number => (p !== '' && /^\d+$/.test(p) ? parseInt(p, 10) : NaN);
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    if (close < 0) return { ip: '', port: NaN };
    const ip = s.slice(1, close);
    const rest = s.slice(close + 1);
    return { ip: isIP(ip) === 6 ? ip : '', port: rest.startsWith(':') ? portOf(rest.slice(1)) : NaN };
  }
  if (isIP(s)) return { ip: s, port: NaN };
  const colon = s.lastIndexOf(':');
  if (colon > 0 && isIP(s.slice(0, colon)) === 4) return { ip: s.slice(0, colon), port: portOf(s.slice(colon + 1)) };
  const dot = s.lastIndexOf('.');
  if (dot > 0 && isIP(s.slice(0, dot)) === 6) return { ip: s.slice(0, dot), port: portOf(s.slice(dot + 1)) };
  return { ip: '', port: NaN };
}

// ─── resolution ───────────────────────────────────────────────────────────────

/**
 * Derive the management path. Pure over the snapshot so it can be exercised with
 * fixtures; every hop carries the reason it is load-bearing.
 */
export function resolveManagementPath(snap: DeviceSnapshot, device: GuardDevice): ManagementPath {
  const hops: PathHop[] = [];
  const warnings: string[] = [];
  const mgmtIp = device.ip_address;

  // 1. Which address object, and therefore which interface, serves the manager?
  const addrRow = snap.addresses.find(
    (a) => !isTrue(a['disabled']) && !isTrue(a['invalid']) && stripCidr(a['address']) === mgmtIp
  );
  const mgmtInterface = addrRow
    ? (addrRow['actual-interface'] || addrRow['interface'] || null)
    : null;

  if (!addrRow) {
    warnings.push(
      `No enabled /ip/address on the device matches ${mgmtIp}; the manager may be reaching it via NAT or a dynamic address.`
    );
  } else {
    hops.push({
      kind: 'address',
      name: addrRow['address'],
      reason: `${addrRow['address']} is the address the manager connects to, on interface ${mgmtInterface}.`,
    });
  }

  // 2. Classify that interface and walk down to the bridge, if any.
  let bridge: string | null = null;
  let mgmtVlanId: number | null = null;
  let taggedManagement = false;
  let mgmtParent: string | null = null;
  const vlanChain: VlanLink[] = [];

  if (mgmtInterface) {
    const vlanIface =
      snap.vlanInterfaces.find((v) => v['name'] === mgmtInterface) ??
      snap.interfaces.find((i) => i['name'] === mgmtInterface && i['type'] === 'vlan');

    if (vlanIface) {
      // Management rides a tagged VLAN sub-interface.
      taggedManagement = true;
      // ...and, stacked (Q-in-Q), every VLAN interface under it.
      let link = snap.vlanInterfaces.find((v) => v['name'] === mgmtInterface);
      while (link && !vlanChain.some((l) => l.name === link?.['name'])) {
        const parentName = link['interface'] || '';
        vlanChain.push({ name: link['name'] || '', vlanId: link['vlan-id'] || '', parent: parentName });
        link = snap.vlanInterfaces.find((v) => v['name'] === parentName);
      }
      const vid = parseInt(vlanIface['vlan-id'] || '', 10);
      mgmtVlanId = isNaN(vid) ? null : vid;
      const parent = vlanIface['interface'] || null;
      hops.push({
        kind: 'vlan-interface',
        name: mgmtInterface,
        reason: `${mgmtInterface} is a VLAN interface carrying VLAN ${mgmtVlanId ?? '?'} on top of ${parent ?? 'an unknown parent'}.`,
      });
      if (parent && snap.bridges.some((b) => b['name'] === parent)) bridge = parent;
      else if (parent) {
        mgmtParent = parent;
        hops.push({ kind: 'port', name: parent, reason: `${parent} is the physical parent of ${mgmtInterface}.` });
      }
    } else if (snap.bridges.some((b) => b['name'] === mgmtInterface)) {
      bridge = mgmtInterface;
    } else {
      hops.push({
        kind: 'port',
        name: mgmtInterface,
        reason: `${mgmtInterface} directly holds the management address.`,
      });
    }
  }

  const bridgeRow = bridge ? snap.bridges.find((b) => b['name'] === bridge) : undefined;
  const bridgeVlanFiltering = isTrue(bridgeRow?.['vlan-filtering']);
  if (bridge) {
    hops.push({
      kind: 'bridge',
      name: bridge,
      reason: bridgeVlanFiltering
        ? `${bridge} is the bridge (the CPU port) carrying management, with VLAN filtering ON — it must be a member of the management VLAN.`
        : `${bridge} is the bridge (the CPU port) carrying management.`,
    });
  }

  // 2b. Which routing table carries the management session?
  const tableRes = resolveMgmtTable(snap, device.api_port, [mgmtInterface, bridge, mgmtParent]);
  const mgmtTable = tableRes.table;
  if (tableRes.note) warnings.push(tableRes.note);
  if (mgmtTable !== MAIN_TABLE) {
    hops.push({
      kind: 'address',
      name: mgmtTable,
      reason: `Management is carried in routing table (VRF) ${mgmtTable}; only routes in that table matter for reaching the manager.`,
    });
  }

  // 3. Where does the manager's traffic physically enter?
  const managerIp = managerIpFromConntrack(snap, device.api_port);
  if (!managerIp && new Set(apiConnectionSources(snap, device.api_port).map((c) => c.ip)).size > 1) {
    warnings.push(
      `Several hosts are connected to the API port, and the manager's own session couldn't be told apart, so the path is worked out from the default gateway instead.`
    );
  }
  let managerGateway: string | null = null;

  // Which next-hop MAC carries the management conversation?
  //  - manager observed and on-subnet  → the manager's own address
  //  - manager observed and off-subnet → the gateway of its route
  //  - manager not observable (switches commonly run without connection tracking)
  //    → the default gateway, which is the return path for any off-subnet manager
  let lookupIp: string | null = null;
  let viaDefaultGw = false;

  if (managerIp) {
    const route = routeFor(snap, managerIp, mgmtTable);
    const gw = route?.['gateway'] ? bareGateway(route['gateway']) || null : null;
    const onLink = snap.arp.some((a) => a['address'] === managerIp);
    lookupIp = onLink ? managerIp : gw;
    if (!onLink && gw && ipToInt(gw) !== null) managerGateway = gw;
  } else {
    const defaultRoute = snap.routes.find((r) => (r['dst-address'] || '') === '0.0.0.0/0' && routeUsable(r, mgmtTable));
    const gw = defaultRoute?.['gateway'] ? bareGateway(defaultRoute['gateway']) || null : null;
    if (gw && ipToInt(gw) !== null) { lookupIp = gw; viaDefaultGw = true; managerGateway = gw; }
  }

  let ingressPort: string | null = null;
  let ingressPortSource: ManagementPath['ingressPortSource'] = 'unknown';

  if (lookupIp) {
    const arpRow = snap.arp.find((a) => a['address'] === lookupIp);
    const mac = arpRow?.['mac-address'];
    if (mac) {
      // The same MAC can be learned in several bridges or VLANs (a router on a
      // stick): only rows for the management bridge, and VLAN when it is
      // known, count, and a MAC learned on two ports is ambiguous, not the first.
      const hostPorts = new Set(
        snap.bridgeHosts
          .filter((h) => (h['mac-address'] || '').toLowerCase() === mac.toLowerCase() && !isTrue(h['local']))
          .filter((h) => !bridge || !h['bridge'] || h['bridge'] === bridge)
          .filter((h) => mgmtVlanId == null || !taggedManagement || !h['vid'] || h['vid'] === String(mgmtVlanId))
          .map((h) => h['on-interface'] || h['interface'] || '')
          .filter(Boolean)
      );
      if (hostPorts.size > 1) {
        warnings.push(`The next-hop MAC is learned on several ports (${[...hostPorts].join(', ')}), so the ingress port is ambiguous.`);
      }
      const port = hostPorts.size === 1 ? [...hostPorts][0] : null;
      if (port) {
        ingressPort = port;
        ingressPortSource = viaDefaultGw ? 'fdb-default-gw' : 'fdb';
      } else if (hostPorts.size === 0 && arpRow?.['interface'] && arpRow['interface'] !== bridge) {
        // ARP resolves to the bridge itself for anything behind it, which is not a
        // port — only useful when the address sits on a real interface.
        ingressPort = arpRow['interface'];
        ingressPortSource = 'inferred';
      }
    }
  }

  if (ingressPort) {
    const why =
      ingressPortSource === 'fdb'
        ? `that is where the manager's next-hop MAC is currently learned`
        : ingressPortSource === 'fdb-default-gw'
          ? `that is where the default gateway (${lookupIp}) is currently learned, and the manager reaches this device through it`
          : `inferred from the ARP entry; not confirmed by the forwarding table`;
    hops.push({
      kind: 'port',
      name: ingressPort,
      reason: `Management traffic arrives on ${ingressPort} — ${why}.`,
    });
  } else if (bridge) {
    warnings.push(`Could not determine which port management arrives on; every port of ${bridge} is treated as potentially load-bearing.`);
  }

  // Untagged management: the VLAN is whatever PVID the ingress port stamps on.
  if (bridge && !taggedManagement) {
    const portRow = ingressPort
      ? snap.bridgePorts.find((p) => p['interface'] === ingressPort && p['bridge'] === bridge)
      : undefined;
    const pvid = parseInt(portRow?.['pvid'] || bridgeRow?.['pvid'] || '', 10);
    mgmtVlanId = isNaN(pvid) ? null : pvid;
  }

  // Tagged at the CPU doesn't mean tagged on the wire: an access port whose
  // PVID is the management VLAN carries it untagged (P2-7).
  let ingressTagged = taggedManagement;
  if (taggedManagement && bridge && ingressPort && mgmtVlanId != null) {
    const portRow = snap.bridgePorts.find((p) => p['interface'] === ingressPort && p['bridge'] === bridge);
    const pvid = parseInt(portRow?.['pvid'] || '', 10);
    const m = vlanMembership(snap, bridge, mgmtVlanId);
    // With filtering off no row lists a port for its PVID alone; RouterOS adds it when filtering goes on.
    const untagged = m.untagged.includes(ingressPort) || filteringOff(snap, bridge);
    if (pvid === mgmtVlanId && untagged && !m.tagged.includes(ingressPort)) ingressTagged = false;
  }

  // 4. Is management carried by a bond: the ingress port, the interface holding
  //    the address, or the parent of its VLAN interface?
  let ingressBond: string | null = null;
  const isBond = (name: string | null): boolean =>
    !!name && snap.interfaces.some((i) => i['name'] === name && i['type'] === 'bond');
  for (const candidate of [ingressPort, mgmtParent, mgmtInterface]) {
    if (isBond(candidate)) { ingressBond = candidate; break; }
  }
  if (ingressBond) {
    hops.push({
      kind: 'bond',
      name: ingressBond,
      reason: `${ingressBond} is a bond; management depends on it keeping at least one running member.`,
    });
  }

  return {
    mgmtIp,
    mgmtInterface,
    bridge,
    bridgeVlanFiltering,
    mgmtVlanId,
    taggedManagement,
    ingressPort,
    ingressPortSource,
    managerIp,
    ingressBond,
    mgmtParent,
    ingressTagged,
    managerGateway,
    vlanChain,
    mgmtTable,
    mgmtTableCertain: tableRes.certain,
    hops,
    warnings,
  };
}
