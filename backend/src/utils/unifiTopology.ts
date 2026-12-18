/**
 * UniFi devices on the topology map (1.2). Pure: given the site's UniFi
 * devices and what discovery already put on the map, where each one goes.
 *
 * A device MikroTik devices hear over LLDP or CDP is that neighbour: matched
 * by MAC, then by address. One already on the map as an SNMP device (#607)
 * stays that node, and gains its UniFi page. Any other gets a node of its
 * own. Each is linked to the UniFi device it uplinks to, by the console's
 * word (no port: the API doesn't say which).
 */

export interface UnifiMapDevice {
  id: number;
  unifiId: string;
  consoleId: number;
  name: string;
  role: 'gateway' | 'switch' | 'ap' | 'other';
  online: boolean;
  mac: string | null;
  ip: string | null;
  uplinkUnifiId: string | null;
}

/**
 * A node already on the map (a neighbour discovery found, or an SNMP device's
 * own), with any other addresses it's known by (an SNMP device's interfaces).
 */
export interface MapNode { id: string; address: string; mac: string; addresses?: string[] }

export interface UnifiPlacement<T extends UnifiMapDevice = UnifiMapDevice> {
  /** Neighbour node → the UniFi device it is. */
  placed: Map<string, T>;
  /** UniFi devices with no node yet: each gets `ext-unifi<id>`. */
  own: T[];
  /** Device to the device it uplinks to, by node id. */
  links: { source: string; target: string }[];
}

export const unifiNodeId = (id: number) => `ext-unifi${id}`;

const norm = (v: string | null | undefined) => String(v ?? '').trim().toLowerCase();

/**
 * @param nodes        nodes on the map that a UniFi device may be
 * @param managed      addresses of managed MikroTik devices: a UniFi device there is one of them, left alone
 * @param linked       pairs of node ids already joined by a cable, so the uplink isn't drawn twice
 */
export function placeUnifi<T extends UnifiMapDevice>(devices: T[], nodes: MapNode[], managed: Set<string>, linked: Set<string> = new Set()): UnifiPlacement<T> {
  const placed = new Map<string, T>();
  const nodeOf = new Map<string, string>();
  const own: T[] = [];
  for (const d of devices) {
    const mac = norm(d.mac);
    const ip = norm(d.ip);
    if (ip && managed.has(ip)) continue;
    const hit = (mac && nodes.find((n) => !placed.has(n.id) && norm(n.mac) === mac))
      || (ip && nodes.find((n) => !placed.has(n.id) && norm(n.address) === ip))
      || (ip && nodes.find((n) => !placed.has(n.id) && (n.addresses ?? []).some((a) => norm(a) === ip)));
    if (hit) {
      placed.set(hit.id, d);
      nodeOf.set(`${d.consoleId}:${d.unifiId}`, hit.id);
    } else {
      own.push(d);
      nodeOf.set(`${d.consoleId}:${d.unifiId}`, unifiNodeId(d.id));
    }
  }
  const links: UnifiPlacement['links'] = [];
  const seen = new Set<string>();
  for (const d of devices) {
    if (!d.uplinkUnifiId) continue;
    const child = nodeOf.get(`${d.consoleId}:${d.unifiId}`);
    const parent = nodeOf.get(`${d.consoleId}:${d.uplinkUnifiId}`);
    if (!child || !parent || child === parent) continue;
    const key = [child, parent].sort().join('|');
    if (seen.has(key) || linked.has(key)) continue;
    seen.add(key);
    links.push({ source: parent, target: child });
  }
  return { placed, own, links };
}
