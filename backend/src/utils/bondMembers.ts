/**
 * A bond member doesn't take part in the bridge: the bond is the bridge port,
 * and its VLANs are set on the bond. VLAN settings sent for a member did
 * nothing (the port editor found no bridge port and returned success) or made
 * a bridge VLAN row RouterOS can't use, so they're refused with the bond named.
 */

/** The bonds as stored: name and RouterOS's `slaves` list. */
export interface BondRow { name: string; slaves: string | null }

/** The first named port that is a member of a bond, with that bond; null if none is. */
export function bondMemberIn(bonds: BondRow[], ports: unknown[]): { port: string; bond: string } | null {
  const memberOf = new Map<string, string>();
  for (const b of bonds) {
    for (const s of (b.slaves ?? '').split(',').map((x) => x.trim()).filter(Boolean)) memberOf.set(s, b.name);
  }
  for (const p of ports) {
    if (typeof p !== 'string') continue;
    const bond = memberOf.get(p.trim());
    if (bond) return { port: p.trim(), bond };
  }
  return null;
}

export function bondMemberRefusal(hit: { port: string; bond: string }): string {
  return `${hit.port} is a member of bond ${hit.bond}. Set VLANs on ${hit.bond}, not on its member ports.`;
}
