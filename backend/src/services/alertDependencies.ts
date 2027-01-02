/**
 * Alert dependencies (D507): a device behind one that's down isn't alerted on
 * its own.
 *
 * When a site's core router (or the switch, or the tunnel endpoint) goes
 * down, every device behind it stops answering too. Alerting each of them
 * buried the one alert that mattered. Now each device remembers the managed
 * device it reaches the manager through (devices.upstream_device_id, the same
 * "way up" the map and the client path use), and going offline checks that
 * chain first:
 *
 *   - something above it is offline, or missing polls: no alert of its own
 *     (offline_alert 'behind'); the device above alerts, and says how many
 *     devices are behind it;
 *   - everything above it looks fine: the device just above is polled at once
 *     and the decision waits for the next missed poll ('checking'), so a
 *     device that is down alone still alerts, one poll later;
 *   - behind something that has come back, but still down itself: it alerts
 *     then.
 *
 * The way up is refreshed from devices that are online only: a device's
 * links are cleared when it goes offline, which is exactly when its way up is
 * needed.
 *
 * A device with no managed device above it on the map, reached through a jump
 * host that names the managed router it is (#567), goes up to that router: a
 * site behind a hub's tunnel is behind the hub. The jump host is the device's
 * own, or its site's default when it has none. One at an address in a network
 * behind a remote site's router (#711) goes up to that router instead, which
 * goes up to the hub. Such a way up is only taken
 * when it doesn't lead back to the device itself: two hubs each reached
 * through a jump host that names the other get one way up between them, not
 * one each way.
 */
import { query } from '../config/database';
import { deviceWaysUp } from './topology/wayUp';
import { inSubnets } from '../utils/siteSubnets';
import { SITE_OUTAGE_WINDOW_SEC } from '../utils/pollFailures';

/** How far up a chain is followed; a loop in bad data stops here too. */
const MAX_DEPTH = 12;

export interface UpstreamLink {
  id: number;
  name: string;
  depth: number;
  status: string;
  /** Missed a poll within the last couple of minutes, though not offline yet. */
  failing: boolean;
}

interface Node { id: number; name: string; status: string; upstream: number | null; failing: boolean }

async function loadGraph(): Promise<Map<number, Node>> {
  const rows = await query<{ id: number; name: string; status: string; upstream_device_id: number | null; failing: boolean }>(
    `SELECT id, name, status, upstream_device_id,
            (poll_failures > 0 AND last_poll_failure_at > NOW() - make_interval(secs => $1)) AS failing
       FROM devices`, [SITE_OUTAGE_WINDOW_SEC]).catch(() => []);
  return new Map(rows.map((r) => [Number(r.id), {
    id: Number(r.id), name: r.name, status: r.status, failing: !!r.failing,
    upstream: r.upstream_device_id == null ? null : Number(r.upstream_device_id),
  }]));
}

/**
 * The devices above one, nearest first. A way up that leads back to the
 * device itself is a loop of peers (two core switches that each see the
 * other as their way up, say), not parents: none of them is above it, so
 * none can keep its alert quiet, and both alert if both go down.
 */
export function chainIn(graph: Map<number, Node>, deviceId: number): UpstreamLink[] {
  const chain: UpstreamLink[] = [];
  const seen = new Set<number>([deviceId]);
  let cur = graph.get(deviceId)?.upstream ?? null;
  while (cur != null && chain.length < MAX_DEPTH) {
    if (cur === deviceId) return [];
    if (seen.has(cur)) break;
    const n = graph.get(cur);
    if (!n) break;
    seen.add(cur);
    chain.push({ id: n.id, name: n.name, depth: chain.length + 1, status: n.status, failing: n.failing });
    cur = n.upstream;
  }
  return chain;
}

/** The devices above this one, nearest first. */
export async function upstreamChain(deviceId: number): Promise<UpstreamLink[]> {
  return chainIn(await loadGraph(), deviceId);
}

/** Each of these devices with what is above it, itself first (depth 0): for what hangs off it, a client say (#708). */
export async function withUpstreams(deviceIds: number[]): Promise<Map<number, UpstreamLink[]>> {
  const graph = await loadGraph();
  return new Map(deviceIds.flatMap((id): [number, UpstreamLink[]][] => {
    const n = graph.get(id);
    return n ? [[id, [{ id: n.id, name: n.name, depth: 0, status: n.status, failing: n.failing }, ...chainIn(graph, id)]]] : [];
  }));
}

export type DependencyVerdict =
  | { kind: 'behind'; via: UpstreamLink }
  | { kind: 'check'; nearest: UpstreamLink }
  | { kind: 'alone' };

/**
 * What a device going offline means, from the chain above it: behind one that
 * is down (or going down), worth checking the one above first, or on its own.
 */
export function dependencyVerdict(chain: UpstreamLink[]): DependencyVerdict {
  const down = chain.find((u) => u.status === 'offline' || u.failing);
  if (down) return { kind: 'behind', via: down };
  const nearest = chain.find((u) => u.status === 'online');
  return nearest ? { kind: 'check', nearest } : { kind: 'alone' };
}

/** How many managed devices reach the manager through this one (its peers in a loop aren't). */
export function behindIn(graph: Map<number, Node>, deviceId: number): number {
  const above = new Set(chainIn(graph, deviceId).map((u) => u.id));
  const children = new Map<number, number[]>();
  for (const n of graph.values()) {
    if (n.upstream == null) continue;
    const list = children.get(n.upstream) ?? [];
    list.push(n.id);
    children.set(n.upstream, list);
  }
  const found = new Set<number>();
  const queue = [...(children.get(deviceId) ?? [])];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === deviceId || found.has(id) || above.has(id)) continue;
    // A device whose own way up leads back through this one's peers isn't behind it.
    if (chainIn(graph, id).length === 0) continue;
    found.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return found.size;
}

export async function devicesBehind(deviceId: number): Promise<number> {
  return behindIn(await loadGraph(), deviceId);
}

export function behindMessage(name: string, via: UpstreamLink): string {
  return `${name} is offline behind ${via.name}, which is ${via.status === 'offline' ? 'offline' : 'not answering'}; not alerted separately`;
}

/**
 * Store each online device's way up. Offline devices keep the last one known:
 * their own links are gone until they answer again.
 */
export async function refreshUpstreams(): Promise<number> {
  const up = new Map<number, number | null>();
  for (const w of await deviceWaysUp(`d.status = 'online'`)) up.set(w.deviceId, w.upstreamDeviceId);
  // The map's way up wins; the jump host's router only fills in for none,
  // and never closes a loop with the ways up already chosen (the map's, an
  // offline device's last one, or a jump host's taken before it, by id).
  const fallbacks = await jumpHostUpstreams();
  if (fallbacks.length) {
    const graph = await loadGraph();
    const next = (id: number): number | null => {
      const node = graph.get(id);
      if (!node) return null;
      if (node.status !== 'online') return node.upstream;
      return up.get(id) ?? null;
    };
    const leadsTo = (from: number, target: number): boolean => {
      const seen = new Set<number>();
      for (let cur: number | null = from; cur != null && !seen.has(cur); cur = next(cur)) {
        if (cur === target) return true;
        seen.add(cur);
      }
      return false;
    };
    for (const j of fallbacks) {
      if (up.get(j.id) == null && !leadsTo(j.up, j.id)) up.set(j.id, j.up);
    }
  }
  const ids = [...up.keys()];
  const ups = [...up.values()];
  const changed = await query<{ id: number }>(
    `UPDATE devices d SET upstream_device_id = u.up
       FROM (SELECT * FROM unnest($1::int[], $2::int[]) AS t(id, up)) u
      WHERE d.id = u.id AND d.id <> COALESCE(u.up, -1) AND d.upstream_device_id IS DISTINCT FROM u.up
      RETURNING d.id`, [ids, ups]);
  // Online with no way up: the gateway, or nothing managed above it.
  const cleared = await query<{ id: number }>(
    `UPDATE devices SET upstream_device_id = NULL
      WHERE status = 'online' AND upstream_device_id IS NOT NULL AND NOT (id = ANY($1::int[]))
      RETURNING id`, [ids]);
  return changed.length + cleared.length;
}

/**
 * Each online device's way up through its jump host (#567): the managed router
 * its own jump host, or else its site's default, says it is. Never itself.
 * By device id, so which edge of a would-be loop is kept doesn't change.
 */
async function jumpHostUpstreams(): Promise<Array<{ id: number; up: number }>> {
  const rows = await query<{ id: number; ip_address: string | null; jump: number; up: number | null }>(
    `SELECT d.id, d.ip_address, j.id AS jump, j.device_id AS up
       FROM devices d
       LEFT JOIN sites s ON s.id = d.site_id
       JOIN jump_hosts j ON j.id = COALESCE(d.jump_host_id, s.default_jump_host_id)
      WHERE d.status = 'online' AND j.device_id IS DISTINCT FROM d.id
      ORDER BY d.id`);
  const sites = await query<{ device_id: number; hub_device_id: number; jump_host_id: number | null; lan_subnets: string[] }>(
    `SELECT device_id, hub_device_id, jump_host_id, lan_subnets FROM remote_sites
      WHERE device_id IS NOT NULL AND lan_subnets <> '{}' ORDER BY id`);
  return rows.flatMap((r) => {
    const site = sites.find((s) => Number(s.device_id) !== Number(r.id)
      && (Number(s.hub_device_id) === Number(r.up) || (s.jump_host_id !== null && Number(s.jump_host_id) === Number(r.jump)))
      && inSubnets(r.ip_address ?? '', s.lan_subnets));
    const up = site?.device_id ?? r.up;
    return up == null ? [] : [{ id: Number(r.id), up: Number(up) }];
  });
}
