/**
 * LLDP heard through a switch, not over a cable (Discussion #85).
 *
 * Two devices that both run LLDP on a management VLAN, and are both plugged
 * into the same switch, hear each other: the switch forwards the VLAN, LLDP
 * frames included, in hardware. Each then reports the other as a neighbour on
 * its VLAN interface, and the map drew a cable between them that isn't there.
 *
 * A managed switch's MAC table settles it: when a third device saw the two
 * LLDP senders on different ports, they're siblings behind that switch, and
 * the direct link is left off the map. Only links reported on a VLAN
 * interface are checked: a physical port's neighbour is a cable.
 *
 * Only the two MACs the LLDP frames came from count: the reporting VLAN
 * interface's and the neighbour's. A device's other MACs (an EoIP tunnel,
 * another port, a radio) can be seen anywhere and say nothing about this
 * link; counting them hid a real cable to a router-mode AP (Discussion #85).
 */

export interface SiblingLink {
  id: number;
  from_device_id: number | null;
  to_device_id: number | null;
  from_interface_type?: string | null;
  /** The MAC of the port that reported the link. */
  from_interface_mac?: string | null;
  /** The MAC the neighbour's frames came from. */
  neighbor_mac?: string | null;
}

/** A MAC seen on a port of a managed device. */
export interface MacSighting { device_id: number; mac: string; port: string | null }

/** The links that are siblings seen through a switch. */
export function siblingLinkIds(links: SiblingLink[], sightings: MacSighting[]): Set<number> {
  // Per MAC: the switch ports it was seen on.
  const seen = new Map<string, { device_id: number; port: string }[]>();
  for (const s of sightings) {
    if (!s.port) continue;
    const mac = s.mac.toUpperCase();
    const list = seen.get(mac) ?? [];
    list.push({ device_id: s.device_id, port: s.port.toLowerCase() });
    seen.set(mac, list);
  }
  const out = new Set<number>();
  for (const l of links) {
    if (l.from_interface_type !== 'vlan' || l.from_device_id == null || l.to_device_id == null) continue;
    if (!l.from_interface_mac || !l.neighbor_mac) continue;
    const a = l.from_device_id;
    const b = l.to_device_id;
    if (a === b) continue;
    const portsOn = (mac: string) => {
      const bySwitch = new Map<number, Set<string>>();
      for (const s of seen.get(mac.toUpperCase()) ?? []) {
        // Either end's own MAC table proves nothing: it is one end of the link.
        if (s.device_id === a || s.device_id === b) continue;
        bySwitch.set(s.device_id, (bySwitch.get(s.device_id) ?? new Set<string>()).add(s.port));
      }
      return bySwitch;
    };
    const ofA = portsOn(l.from_interface_mac);
    const ofB = portsOn(l.neighbor_mac);
    for (const [sw, pa] of ofA) {
      const pb = ofB.get(sw);
      // Behind different ports of the same switch: not one cable between them.
      if (pb && [...pa].some((p) => !pb.has(p)) && [...pb].some((p) => !pa.has(p))) {
        out.add(l.id);
        break;
      }
    }
  }
  return out;
}
