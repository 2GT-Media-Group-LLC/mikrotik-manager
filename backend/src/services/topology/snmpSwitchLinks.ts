/**
 * Cables to an SNMP switch that spanning tree proves (#729).
 *
 * Discovery alone can't place a switch heard on a port that hears several
 * neighbours: it can't say which of them is plugged in, so nothing is drawn.
 * But the managed devices around a switch that runs spanning tree know it:
 *
 *  - Below it: a device's root port names the bridge at its far end, by an id
 *    that carries the bridge's MAC. When that MAC is the switch's, the cable
 *    is from that root port to the switch.
 *  - Above it: those devices also report the switch's own cost to the root.
 *    Any switch in between would add its own cost, so a device on the same
 *    tree that hears the switch on a port, and whose cost to the root plus
 *    that port's own cost is exactly the switch's, is cabled to it.
 *
 * Anything short of that draws nothing, as before: a link that isn't there is
 * worse than one drawn by hand.
 */
import type { StpBridge, UpstreamVerdict } from '../../utils/stpUpstream';

/** An SNMP device on the map. */
export interface SnmpMapSwitch {
  extId: string;
  siteId: number;
  name: string;
  address: string;
  /** Every address it answers on, lower-case. */
  addresses: Set<string>;
}

/** A neighbour a managed device heard, as stored. */
export interface Sighting {
  from_device_id: number | null;
  from_interface?: string | null;
  to_device_id: number | null;
  neighbor_address?: string | null;
  neighbor_mac?: string | null;
  link_type?: string | null;
}

export interface SwitchLink {
  deviceId: number;
  port: string | null;
  extId: string;
  bridgeName: string;
  /** Which end's root port the cable is on: the device below the switch, or the switch below the device. */
  rootEnd: 'from' | 'to';
}

type Bridge = StpBridge & { designated_cost?: number | null };

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const hex = (s: string | null | undefined) => norm(s).replace(/[^0-9a-f]/g, '');
/** The MAC in a bridge id: "0x8000.F4:1E:57:51:74:1E". */
export const bridgeMac = (id: string | null | undefined) => hex(norm(id).split('.').pop());

/** What spanning tree charges for a link of this speed: 802.1D-2004's values, and the older short ones. */
const SHORT_COST: Record<number, number> = { 10: 100, 100: 19, 1000: 4, 10000: 2 };
export const linkCosts = (mbps: number): number[] => [Math.round(20_000_000 / mbps), ...(SHORT_COST[mbps] ? [SHORT_COST[mbps]] : [])];

/** Each switch's MACs, as its site's devices heard them at one of its addresses. */
export function switchMacs(switches: SnmpMapSwitch[], links: Sighting[], siteOf: (deviceId: number) => number | null | undefined): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of switches) {
    const macs = new Set<string>();
    for (const l of links) {
      if (l.to_device_id != null || l.from_device_id == null || siteOf(l.from_device_id) !== s.siteId) continue;
      const mac = hex(l.neighbor_mac);
      if (mac.length === 12 && s.addresses.has(norm(l.neighbor_address))) macs.add(mac);
    }
    out.set(s.extId, macs);
  }
  return out;
}

export function snmpSwitchLinks(input: {
  switches: SnmpMapSwitch[];
  bridges: Bridge[];
  verdicts: UpstreamVerdict[];
  links: Sighting[];
  siteOf: (deviceId: number) => number | null | undefined;
  /** A port's link speed, in Mbps, where it's known. */
  rateOf: (deviceId: number, port: string) => number | null;
}): SwitchLink[] {
  const { switches, bridges, verdicts, links, siteOf, rateOf } = input;
  const macs = switchMacs(switches, links, siteOf);
  const out: SwitchLink[] = [];

  for (const s of switches) {
    const mine = macs.get(s.extId)!;
    // A MAC two SNMP devices in the site share names neither.
    const isMine = (mac: string) => mine.has(mac)
      && !switches.some((o) => o !== s && o.siteId === s.siteId && macs.get(o.extId)!.has(mac));

    const below = verdicts.filter((v) => v.confidence === 'external-upstream' && isMine(bridgeMac(v.designatedBridgeId)))
      .flatMap((v) => bridges.filter((b) => b.device_id === v.deviceId && b.bridge_name === v.bridgeName && siteOf(b.device_id) === s.siteId));
    for (const b of below) {
      out.push({ deviceId: b.device_id, port: b.root_port ?? null, extId: s.extId, bridgeName: b.bridge_name, rootEnd: 'from' });
    }
    if (below.length === 0) continue;

    // The switch's own cost to the root, on which the devices below it agree.
    const costs = new Set(below.map((b) => b.designated_cost ?? null));
    const roots = new Set(below.map((b) => norm(b.root_bridge_id)));
    const [cost] = costs;
    const [root] = roots;
    if (costs.size !== 1 || roots.size !== 1 || cost == null || !root) continue;

    const belowIds = new Set(below.map((b) => b.device_id));
    const above: SwitchLink[] = [];
    for (const b of bridges) {
      if (belowIds.has(b.device_id) || siteOf(b.device_id) !== s.siteId || norm(b.root_bridge_id) !== root || b.root_path_cost == null) continue;
      const heardOn = new Set(links
        .filter((l) => l.from_device_id === b.device_id && l.to_device_id == null && l.from_interface && isMine(hex(l.neighbor_mac)))
        .map((l) => l.from_interface!));
      const ports = [...heardOn].filter((port) => {
        if (port === b.root_port) return false;
        const rate = rateOf(b.device_id, port);
        if (!rate || !linkCosts(rate).includes(cost - b.root_path_cost!)) return false;
        // LLDP naming something else there means that is what's plugged in,
        // unless it's a device below this switch, heard through it.
        return !links.some((l) => l.from_device_id === b.device_id && l.from_interface === port && norm(l.link_type) === 'lldp'
          && !isMine(hex(l.neighbor_mac)) && !(l.to_device_id != null && belowIds.has(l.to_device_id)));
      });
      if (ports.length === 1) above.push({ deviceId: b.device_id, port: ports[0], extId: s.extId, bridgeName: b.bridge_name, rootEnd: 'to' });
    }
    // Two that both fit can't be told apart.
    if (new Set(above.map((l) => l.deviceId)).size === 1) out.push(above[0]);
  }
  return out;
}
