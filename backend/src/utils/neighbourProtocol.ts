/**
 * Which protocol found a /ip/neighbor entry, ranked by how much it says about
 * the cable: lldp (point-to-point) > cdp > mndp (MikroTik broadcast, can span a
 * whole bridge domain).
 *
 * RouterOS v6 has no discovered-by field. Its LLDP entries fill system-caps or
 * system-description, which MNDP-only entries leave empty, so those count as
 * LLDP (D507: v6 router-mode CPEs, with no bridge and so no STP, got no link).
 */
export interface NeighbourProtocol {
  /** lldp, cdp or mndp: what the topology ranks links by. */
  linkType: string;
  /** RouterOS's own list, or 'lldp' when inferred on v6; null when nothing says. */
  stored: string | null;
}

export function neighbourProtocol(nb: Record<string, string | undefined>): NeighbourProtocol {
  const raw = (nb['discovered-by'] || '').toLowerCase();
  if (!raw) {
    const lldpFields = [nb['system-caps'], nb['system-caps-enabled'], nb['system-description']];
    if (lldpFields.some((v) => (v ?? '').trim())) return { linkType: 'lldp', stored: 'lldp' };
    return { linkType: 'mndp', stored: null };
  }
  const linkType = raw.includes('lldp') ? 'lldp' : raw.includes('cdp') ? 'cdp' : raw.includes('mndp') ? 'mndp' : raw;
  return { linkType, stored: raw };
}
