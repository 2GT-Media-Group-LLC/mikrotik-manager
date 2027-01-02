import type { TopologyLink } from '../types';

/**
 * Whether a link belongs in the Discovered Links table: not one drawn by hand,
 * and not a computer nothing is known about (#750).
 */
export const inLinksTable = (link: TopologyLink): boolean => link.link_type !== 'manual' && link.host !== null;

/** The far end of a link, for the table. */
export function neighborLabel(link: TopologyLink): string {
  return link.to_device_name || link.neighbor_identity || link.host?.name || (link.host?.computer ? 'Computer' : '—');
}
