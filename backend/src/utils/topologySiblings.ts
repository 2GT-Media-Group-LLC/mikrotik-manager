/**
 * LLDP heard through a switch, not over a cable (Discussion #85).
 *
 * Two devices that both run LLDP on a management VLAN, and are both plugged
 * into the same switch, hear each other: the switch forwards the VLAN, LLDP
 * frames included, in hardware. Each then reports the other as a neighbour on
 * its VLAN interface, and the map drew a cable between them that isn't there.
 *
 * A managed switch's MAC table settles it: when a third device saw one of
 * them on one port and the other on a different port, they're siblings behind
 * that switch, and the direct link is left off the map. Only links reported
 * on a VLAN interface are checked: a physical port's neighbour is a cable.
 */

export interface SiblingLink {
  id: number;
  from_device_id: number | null;
  to_device_id: number | null;
  from_interface_type?: string | null;
}

/** A MAC seen on a port of a managed device. */
export interface MacSighting { device_id: number; mac: string; port: string | null }

/**
 * The links that are siblings seen through a switch. `macsOf` maps a managed
 * device to its own MACs (upper case).
 */
export function siblingLinkIds(
  links: SiblingLink[], macsOf: Map<number, Set<string>>, sightings: MacSighting[],
): Set<number> {
  const owner = new Map<string, number>();
  for (const [id, macs] of macsOf) for (const m of macs) owner.set(m, id);
  // Per switch: the ports each managed device was seen on.
  const seen = new Map<number, Map<number, Set<string>>>();
  for (const s of sightings) {
    const dev = owner.get(s.mac.toUpperCase());
    if (dev == null || dev === s.device_id || !s.port) continue;
    const bySwitch = seen.get(s.device_id) ?? new Map<number, Set<string>>();
    const ports = bySwitch.get(dev) ?? new Set<string>();
    ports.add(s.port.toLowerCase());
    bySwitch.set(dev, ports);
    seen.set(s.device_id, bySwitch);
  }
  const out = new Set<number>();
  for (const l of links) {
    if (l.from_interface_type !== 'vlan' || l.from_device_id == null || l.to_device_id == null) continue;
    const a = l.from_device_id;
    const b = l.to_device_id;
    if (a === b) continue;
    for (const [sw, byDev] of seen) {
      if (sw === a || sw === b) continue;
      const pa = byDev.get(a);
      const pb = byDev.get(b);
      // Behind different ports of the same switch: not one cable between them.
      if (pa && pb && [...pa].some((p) => !pb.has(p)) && [...pb].some((p) => !pa.has(p))) {
        out.add(l.id);
        break;
      }
    }
  }
  return out;
}
