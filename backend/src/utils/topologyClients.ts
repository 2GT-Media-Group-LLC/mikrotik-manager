/**
 * Client devices on the topology map (#147): laptops, phones and the like,
 * attached to the switch port or access point they really connect through.
 *
 * One client is usually seen by several devices at once. The router sees it
 * in ARP on a bridge or VLAN interface, every switch between them learns its
 * MAC on whichever port leads towards it, and an AP has it in its registration
 * table. Only one of those is where it's plugged in:
 *
 *   1. an access point's registration table (wireless): it is associated there;
 *   2. a switch port with no neighbour behind it: an access port;
 *   3. a port facing a neighbour the manager doesn't manage (an unmanaged
 *      switch seen over LLDP): the client is behind that neighbour, and the map
 *      draws it there;
 *   4. anything else (ARP on a bridge, a port facing another managed device)
 *      says only that the client is somewhere downstream. Used as a last
 *      resort, marked as an unknown port.
 */

export interface ClientSighting {
  mac_address: string;
  device_id: number;
  interface_name: string | null;
  client_type: string | null;
  last_seen: string | null;
  hostname: string | null;
  custom_name: string | null;
  ip_address: string | null;
  vendor: string | null;
  /** "VLAN 1212 · guest", or a VLAN interface's name, for grouping on the map (#296). */
  vlan?: string | null;
  /** The site of the device that saw it, so a name is only borrowed within one (#514). */
  site_id?: number | null;
  /** Its place in the Clients page's order of this MAC's sightings, 1 first (#646). */
  pick?: number | string | null;
  /** Its place in the order of the site's sightings of this MAC by whose address is current, 1 first (#646). */
  ip_pick?: number | string | null;
}

export interface TopoClient {
  mac: string;
  name: string;
  ip: string | null;
  deviceId: number;
  interface: string | null;
  wireless: boolean;
  /** False when only ARP or an uplink saw it, so the attachment is a guess. */
  portKnown: boolean;
  /** Seen on a port facing an unmanaged neighbour: it is behind that neighbour. */
  behindNeighbour: boolean;
  /** The VLAN it was seen in, labelled (#296); null when not known. */
  vlan: string | null;
  /** For the card and its hover (#296). */
  vendor: string | null;
  lastSeen: string | null;
}

/**
 * A client's VLAN as a label (#296): the VLAN interface it was seen on, by name;
 * otherwise "VLAN <id>", with the VLAN interface or bridge VLAN name the device
 * has for that id when it isn't just "VLAN <id>" again.
 */
export function vlanLabel(
  deviceId: number, iface: string | null, vlanId: number | null,
  portTypes: Map<string, string>, vlanNames: Map<string, string>,
): string | null {
  if (iface && portTypes.get(key(deviceId, iface)) === 'vlan') return iface;
  if (vlanId == null) return null;
  const name = vlanNames.get(`${deviceId}:${vlanId}`);
  return `VLAN ${vlanId}${name && !/^vlan\s*\d+$/i.test(name.trim()) ? ` · ${name.trim()}` : ''}`;
}

/** A port a client can be plugged into, rather than a bridge, VLAN or tunnel. */
export function isPortLike(name: string | null, type?: string | null): boolean {
  if (type) return ['ether', 'wlan', 'wifi', 'bond', 'cap'].includes(type);
  return !!name && /^(ether|sfp|qsfp|combo|wlan|wifi|bond)/i.test(name);
}

const key = (deviceId: number, iface: string | null) => `${deviceId}:${(iface ?? '').toLowerCase()}`;

/**
 * One attachment per MAC. `uplinks` holds device:port pairs that face another
 * managed device (a client seen there is further along), `neighbourPorts` those
 * facing a neighbour the manager doesn't manage, and `portTypes` the interface
 * type of each device:port, when known.
 */
export function clientAttachments(
  sightings: ClientSighting[],
  uplinks: Set<string>,
  portTypes: Map<string, string>,
  neighbourPorts: Set<string> = new Set(),
): TopoClient[] {
  const byMac = new Map<string, ClientSighting[]>();
  for (const s of sightings) {
    const mac = s.mac_address.toUpperCase();
    if (!byMac.has(mac)) byMac.set(mac, []);
    byMac.get(mac)!.push(s);
  }
  const rank = (s: ClientSighting): number => {
    if (s.client_type === 'wireless') return 0;
    const k = key(s.device_id, s.interface_name);
    if (uplinks.has(k) || !isPortLike(s.interface_name, portTypes.get(k))) return 3;
    return neighbourPorts.has(k) ? 2 : 1;
  };
  const out: TopoClient[] = [];
  for (const [mac, list] of byMac) {
    // A tie goes the way the Clients page has it (#646). Settled by the latest
    // sighting, it flipped between two devices that both refresh every poll.
    const pick = (s: ClientSighting) => (s.pick == null ? Infinity : Number(s.pick));
    const best = [...list].sort((a, b) =>
      rank(a) - rank(b) || pick(a) - pick(b)
      || (Date.parse(b.last_seen ?? '') || 0) - (Date.parse(a.last_seen ?? '') || 0))[0];
    const r = rank(best);
    // The AP that places a client rarely knows its name or address; the DHCP
    // server's sighting in the same site does (#514).
    const site = best.site_id ?? 0;
    const others = list.filter((s) => (s.site_id ?? 0) === site)
      .sort((a, b) => (Date.parse(b.last_seen ?? '') || 0) - (Date.parse(a.last_seen ?? '') || 0));
    const hostname = best.hostname || others.find((s) => s.hostname)?.hostname || null;
    // The client's current address, which the sighting that places it may not
    // hold (#646): a switch keeps the address it last had in its management
    // VLAN after the client moved to a VLAN the switch has no address in.
    const ipPick = (s: ClientSighting) => (s.ip_pick == null ? Infinity : Number(s.ip_pick));
    const current = others.filter((s) => s.ip_address && s.ip_pick != null).sort((a, b) => ipPick(a) - ipPick(b))[0];
    const ip = current?.ip_address || best.ip_address || others.find((s) => s.ip_address)?.ip_address || null;
    out.push({
      mac,
      name: (best.custom_name || hostname || best.vendor || mac).trim(),
      ip,
      deviceId: best.device_id,
      interface: best.interface_name,
      wireless: best.client_type === 'wireless',
      portKnown: r < 3,
      behindNeighbour: r === 2,
      vlan: best.vlan ?? null,
      vendor: best.vendor ?? null,
      lastSeen: best.last_seen ?? null,
    });
  }
  return out.sort((a, b) => a.deviceId - b.deviceId || a.name.localeCompare(b.name));
}
