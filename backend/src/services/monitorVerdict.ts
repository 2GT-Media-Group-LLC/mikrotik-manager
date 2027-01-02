/**
 * Whether missed pings are the target's own doing (#708).
 *
 * The same questions as for a managed device going offline, in the same code
 * (alertDependencies.ts, offlineAlerts.ts), asked about what the target hangs
 * off: a client, the device that sees it; a node, the devices its hand-drawn
 * links lead to, or else the router on its network. When everything it could
 * be reached through is down, or its site is, or nothing answers MikroMan at
 * all, the target is Unknown and nobody is alerted.
 */
import { query } from '../config/database';
import { isSiteInMaintenance } from '../routes/maintenanceWindows';
import { CLIENT_SIGHTINGS, CLIENT_SIGHTING_ORDER, INFRA_PORTS_CTE } from '../utils/clientPorts';
import { isBlockedAddress } from '../utils/deviceAddress';
import type { Verdict } from '../utils/monitorState';
import { dependencyVerdict, withUpstreams, type UpstreamLink } from './alertDependencies';
import type { MonitorTarget } from './monitorStore';
import { plannedOutages, siteGoingQuiet } from './offlineAlerts';

/** A target that missed its pings: its state as of this round. */
export interface Missing { target: MonitorTarget; failingSince: Date; gatewayId: number | null; /** Waited long enough for what's above it. */ waited: boolean }

interface DeviceRow { id: number; site_id: number | null; status: string; failing: boolean; last_seen: Date | null }

/** What a node is joined to by hand: managed devices, and other nodes. */
export interface HandLinks { devices: Map<number, Set<number>>; nodes: Map<number, Set<number>> }

/**
 * The managed devices a node leads to over hand-drawn links, through other
 * nodes too (an unmanaged switch). Not through a node that is offline itself:
 * then `cut` says a way was lost there. `unsure`: a node on the way has missed
 * pings, and isn't judged yet.
 */
export function reach(nodeId: number, links: HandLinks, nodeState: (id: number) => 'up' | 'failing' | 'down'): { devices: number[]; cut: boolean; unsure: boolean } {
  const devices = new Set<number>();
  const seen = new Set([nodeId]);
  const queue = [nodeId];
  let cut = false;
  let unsure = false;
  while (queue.length) {
    const at = queue.shift()!;
    for (const d of links.devices.get(at) ?? []) devices.add(d);
    for (const n of links.nodes.get(at) ?? []) {
      if (seen.has(n)) continue;
      seen.add(n);
      const s = nodeState(n);
      if (s === 'down') { cut = true; continue; }
      if (s === 'failing') unsure = true;
      queue.push(n);
    }
  }
  return { devices: [...devices], cut, unsure };
}

/** What the ways to a target say together: only when none is up is it behind something. */
export function judgeWays(
  ways: { chain: UpstreamLink[]; freshSince: (id: number) => boolean }[], cut: boolean, unsure: boolean,
): { kind: 'behind'; deviceId: number | null } | { kind: 'check'; deviceId: number | null } | { kind: 'alone' } {
  let check: number | null | undefined;
  let down: number | null | undefined = cut ? null : undefined;
  for (const w of ways) {
    const v = dependencyVerdict(w.chain);
    if (v.kind === 'behind') down ??= v.via.id;
    else if (v.kind === 'check' && !w.freshSince(v.nearest.id)) check ??= v.nearest.id;
    else if (!unsure) return { kind: 'alone' };
    else check ??= null;
  }
  if (check !== undefined || (unsure && down === undefined)) return { kind: 'check', deviceId: check ?? null };
  return down === undefined ? { kind: 'alone' } : { kind: 'behind', deviceId: down };
}

async function clientDevices(missing: Missing[]): Promise<Map<number, number>> {
  const clients = missing.filter((m) => m.target.clientMac);
  if (clients.length === 0) return new Map();
  const rows = await query<{ id: number; device_id: number }>(
    `WITH ${INFRA_PORTS_CTE}
     SELECT DISTINCT ON (w.id) w.id, c.device_id
       FROM unnest($1::int[], $2::text[], $3::int[]) AS w(id, mac, site_id)
       JOIN ${CLIENT_SIGHTINGS} c ON c.mac_address IN (w.mac, UPPER(w.mac))
       JOIN devices d ON d.id = c.device_id AND d.site_id IS NOT DISTINCT FROM w.site_id
      ORDER BY w.id, ${CLIENT_SIGHTING_ORDER}`,
    [clients.map((m) => m.target.id), clients.map((m) => m.target.clientMac), clients.map((m) => m.target.siteId)]);
  return new Map(rows.map((r) => [r.id, r.device_id]));
}

async function handLinks(missing: Missing[]): Promise<HandLinks> {
  const out: HandLinks = { devices: new Map(), nodes: new Map() };
  if (!missing.some((m) => m.target.nodeId !== null)) return out;
  const rows = await query<{ a_device_id: number | null; a_node_id: number | null; b_device_id: number | null; b_node_id: number | null }>(
    `SELECT a_device_id, a_node_id, b_device_id, b_node_id FROM topology_hand_links WHERE a_node_id IS NOT NULL OR b_node_id IS NOT NULL`);
  const add = (m: Map<number, Set<number>>, k: number, v: number) => { const s = m.get(k); if (s) s.add(v); else m.set(k, new Set([v])); };
  for (const r of rows) {
    if (r.a_node_id !== null && r.b_node_id !== null) { add(out.nodes, r.a_node_id, r.b_node_id); add(out.nodes, r.b_node_id, r.a_node_id); }
    else if (r.a_node_id !== null && r.b_device_id !== null) add(out.devices, r.a_node_id, r.b_device_id);
    else if (r.b_node_id !== null && r.a_device_id !== null) add(out.devices, r.b_node_id, r.a_device_id);
  }
  return out;
}

/** Judge every target that has missed enough pings. `all`: every target, as of this round. */
export async function verdicts(missing: Missing[], all: readonly MonitorTarget[], poke: (deviceId: number) => void): Promise<Map<number, Verdict>> {
  const out = new Map<number, Verdict>();
  if (missing.length === 0) return out;

  const [devices, seenBy, links] = await Promise.all([
    query<DeviceRow>(
      `SELECT id, site_id, status, last_seen, (status = 'offline' OR poll_failures > 0) AS failing
         FROM devices WHERE status NOT IN ('disabled', 'unknown') AND NOT intermittent`),
    clientDevices(missing),
    handLinks(missing),
  ]);
  const lastSeen = new Map(devices.map((d) => [d.id, d.last_seen?.getTime() ?? 0]));
  const byNode = new Map(all.filter((t) => t.nodeId !== null).map((t) => [t.nodeId!, t]));
  const nodeState = (id: number) => {
    const s = byNode.get(id)?.state;
    return !s ? 'up' : s.state === 'offline' ? 'down' : s.failures > 0 ? 'failing' : 'up';
  };

  // What each hangs off.
  const ways = new Map(missing.map((m) => {
    if (m.target.clientMac) {
      const d = seenBy.get(m.target.id);
      return [m.target.id, { devices: d === undefined ? [] : [d], cut: false, unsure: false }] as const;
    }
    const r = reach(m.target.nodeId!, links, nodeState);
    // No way drawn: the router on its network is what it hangs off.
    return [m.target.id, r.devices.length || r.cut || m.gatewayId === null ? r : { ...r, devices: [m.gatewayId] }] as const;
  }));
  const chains = await withUpstreams([...new Set([...ways.values()].flatMap((w) => w.devices))]);
  const planned = await plannedOutages([...chains.keys()]);
  const quiet = new Map<number | null, boolean>();
  const maintenance = new Map<number | null, boolean>();
  const newestAnswer = Math.max(0, ...devices.map((d) => d.last_seen?.getTime() ?? 0), ...all.map((t) => t.state.lastOkAt?.getTime() ?? 0));

  for (const m of missing) {
    const { target } = m;
    const since = m.failingSince.getTime();

    // Nothing at all has answered MikroMan since: its own network, not this target.
    if (newestAnswer < since && (devices.length > 0 || all.length >= 3)) {
      const allFailing = devices.every((d) => d.failing) && all.every((t) => t.state.state !== 'online' || t.state.failures > 0);
      if (allFailing) { out.set(target.id, { kind: 'outside', reason: 'own_network', deviceId: null }); continue; }
      if (!m.waited) { out.set(target.id, { kind: 'wait' }); continue; }
    }

    const w = ways.get(target.id)!;
    const judged = judgeWays(
      w.devices.flatMap((id) => (chains.has(id) ? [{ chain: chains.get(id)!, freshSince: (d: number) => (lastSeen.get(d) ?? Infinity) > since }] : [])),
      w.cut, w.unsure);
    if (judged.kind === 'behind') { out.set(target.id, { kind: 'outside', reason: 'behind', deviceId: judged.deviceId }); continue; }

    // The site as a whole, for what is inside it: an address on the internet has its own way.
    if (!target.state.address || isBlockedAddress(target.state.address)) {
      if (!quiet.has(target.siteId)) {
        const own = devices.filter((d) => d.site_id === target.siteId);
        quiet.set(target.siteId, (own.length > 0 && own.every((d) => d.status === 'offline')) || (await siteGoingQuiet(target.siteId)) !== null);
      }
      if (quiet.get(target.siteId)) { out.set(target.id, { kind: 'outside', reason: 'site_down', deviceId: null }); continue; }
    }

    if (judged.kind === 'check' && !m.waited) {
      if (judged.deviceId !== null) poke(judged.deviceId);
      out.set(target.id, { kind: 'wait' });
      continue;
    }
    if (!maintenance.has(target.siteId)) maintenance.set(target.siteId, await isSiteInMaintenance(target.siteId));
    out.set(target.id, {
      kind: 'alone', planned: maintenance.get(target.siteId)! || (w.devices.length > 0 && w.devices.every((d) => planned.has(d))),
    });
  }
  return out;
}
