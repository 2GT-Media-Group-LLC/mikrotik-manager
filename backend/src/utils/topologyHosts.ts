import type { LinkRow } from '../services/topology/buildTopology';

/**
 * Names for the computers in the Discovered Links table (#750). Windows sends
 * LLDP with no system name and no capabilities, so the row had nothing in it.
 * buildTopology says which neighbors are hosts (`host_id`); this says what is
 * known about each, and the page leaves out the ones nothing is known about.
 */

/** A client the devices of a site know, by MAC address. */
export interface KnownClient { mac: string; site_id: number | null; name: string | null; address: string | null }

/** What the map itself calls a neighbor: a name given by hand, an SNMP or a UniFi device. */
export interface KnownNeighbor { name: string | null; computer: boolean }

export interface LinkHost {
  name: string | null;
  address: string | null;
  /** False when someone, SNMP or UniFi says it's something else. */
  computer: boolean;
}

/** A link as it's sent: a host's details, or `host: null` when there's nothing to say. */
export type NamedLink = Omit<LinkRow, 'host_id'> & { host?: LinkHost | null };

const clientKey = (mac: string, site: number | null | undefined) => `${site ?? 0}|${mac.trim().toLowerCase()}`;

/** The MAC addresses of the links' hosts, to look up. */
export function hostMacs(links: LinkRow[]): string[] {
  return [...new Set(links.flatMap((l) => (l.host_id && l.neighbor_mac ? [l.neighbor_mac.trim().toLowerCase()] : [])))];
}

/**
 * @param siteOf the site of a managed device: a name is only borrowed within a site (#514)
 * @param known what the map calls a neighbor, by its node id
 */
export function nameHosts(
  links: LinkRow[], clients: KnownClient[],
  siteOf: (deviceId: number) => number | null | undefined, known: Map<string, KnownNeighbor>,
): NamedLink[] {
  const byMac = new Map(clients.map((c) => [clientKey(c.mac, c.site_id), c]));
  return links.map(({ host_id: hostId, ...link }) => {
    if (!hostId) return link;
    const client = link.neighbor_mac && link.from_device_id != null
      ? byMac.get(clientKey(link.neighbor_mac, siteOf(link.from_device_id))) : undefined;
    const mapped = known.get(hostId);
    const name = mapped?.name?.trim() || client?.name?.trim() || link.neighbor_platform?.trim() || null;
    const address = link.neighbor_address || client?.address || null;
    return { ...link, host: name || address ? { name, address, computer: mapped?.computer ?? true } : null };
  });
}
