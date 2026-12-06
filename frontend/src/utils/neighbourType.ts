/**
 * What a neighbour that discovery found is, from what it announces over LLDP,
 * CDP or MNDP. Pure, so the map builder (utils/topologyGraph) can use it as
 * well as the cards (components/topology/nodes).
 */
import type { ExternalTopologyNode } from '../types';

const capsOf = (caps: string | undefined) => (caps ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);

/**
 * What a neighbour's LLDP capabilities say it is. A computer with a software
 * bridge (Hyper-V, a Linux bridge) advertises "bridge" as well as "station",
 * and was labelled a switch (#260); an access point advertises "bridge" and
 * "wlan-ap". Those win over "bridge". "bridge" stays ahead of "router",
 * because a layer-3 switch advertises both. RouterOS prints a pure end device
 * as "station-only", which some send next to bridge and router as well.
 */
export function capsLabel(caps: string | undefined): string {
  const c = capsOf(caps);
  if (c.includes('station') || c.includes('station-only')) return 'Computer';
  if (c.includes('wlan-ap'))   return 'AP';
  if (c.includes('telephone')) return 'Phone';
  if (c.includes('bridge'))    return 'Switch';
  if (c.includes('router'))    return 'Router';
  return '';
}

/**
 * Access points that advertise only "bridge" in LLDP, told apart by what they
 * call themselves: a Cisco 9120 was labelled a switch (#367). Model codes are
 * matched as written; the words in any case.
 */
const AP_WORDS = /\b(access[- ]?point|ap software|aironet)\b/i;
const AP_MODELS = /\b(AIR-[A-Z]*AP[0-9A-Z-]*|C91[0-9]{2}AX[A-Z0-9-]*|CW91[0-9]{2}[A-Z0-9-]*|UAP(-[A-Za-z0-9]+)*|U6(-[A-Za-z0-9]+)*|U7(-[A-Za-z0-9]+)*|AP-[0-9]{3}[A-Z]*|MR[0-9]{2}[A-Z]?|EAP[0-9]{3}|cAP|wAP)\b/;

/** A desktop operating system: a Mac sharing Wi-Fi advertises bridge and wlan-ap. */
const DESKTOP_OS = /^(darwin|macos|windows|microsoft windows)\b/i;

/**
 * What a neighbour is, from its LLDP capabilities and, failing a clear answer,
 * its platform or system description. A Cisco 9120's platform is only "Cisco";
 * its description says "Cisco AP Software, C9120AXI..." (#367).
 */
export function neighbourType(caps: string | undefined, platform: string | undefined, description?: string): string {
  if (platform && DESKTOP_OS.test(platform.trim())) return 'Computer';
  const byCaps = capsLabel(caps);
  if (byCaps === 'AP' || byCaps === 'Computer' || byCaps === 'Phone') return byCaps;
  for (const said of [platform, description]) {
    if (said && (AP_WORDS.test(said) || AP_MODELS.test(said))) return 'AP';
  }
  return byCaps;
}

/** Types given by hand (NODE_KINDS) that carry traffic for others. */
const GEAR_KINDS = new Set(['modem', 'cloud', 'router', 'firewall', 'switch', 'ap']);
const GEAR_TYPES = new Set(['AP', 'Switch', 'Router']);
/** Capabilities with no type of their own that still forward: repeaters, cable modems, VLAN bridges. */
const GEAR_CAPS = ['repeater', 'docsis-cable-device', 'cvlan', 'svlan', 'tpmr'];

/**
 * Whether a discovered neighbour is network gear (a switch, router, access
 * point, modem) rather than a computer, server, phone, printer or UPS that
 * speaks LLDP. A type given by hand decides. Anything that says it runs
 * RouterOS is gear: MNDP sends no capabilities.
 */
export function isNetworkGear(n: Pick<ExternalTopologyNode, 'caps' | 'platform' | 'description'>, kindByHand?: string | null): boolean {
  if (kindByHand) return GEAR_KINDS.has(kindByHand);
  if (/^mikrotik\b/i.test((n.platform ?? '').trim())) return true;
  const type = neighbourType(n.caps, n.platform, n.description);
  if (type) return GEAR_TYPES.has(type);
  return capsOf(n.caps).some((c) => GEAR_CAPS.includes(c));
}
