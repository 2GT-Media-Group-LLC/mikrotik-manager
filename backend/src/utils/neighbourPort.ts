// The physical port a neighbour was heard on (#676).
//
// RouterOS reports a neighbour on the interface discovery saw it on. Over a
// VLAN that's the VLAN interface ("VLAN10_Server"), not the cable's port, so
// the topology map labelled links with VLAN names. A VLAN interface sits on a
// port, a bond or a bridge, perhaps through another VLAN (QinQ); on a bridge,
// the port is the one the bridge learned the neighbour's MAC address on.

export interface PortContext {
  /** VLAN interface name → the interface it sits on. */
  vlanParent: Map<string, string>;
  /** Bridge names. */
  bridges: Set<string>;
  /** `bridge|mac` (lower-case MAC) → the bridge port the MAC was learned on. */
  learnedOn: Map<string, string>;
}

/** The key learnedOn uses. */
export const learnedKey = (bridge: string, mac: string) => `${bridge}|${mac.toLowerCase()}`;

/**
 * The port to show for a neighbour heard on `iface`, and the interface it was
 * reported on when that differs (null otherwise). Where the port can't be
 * told (a bridge that hasn't learned the MAC), the nearest known interface is
 * kept, so the result is never worse than what RouterOS reported.
 */
export function neighbourPort(iface: string, mac: string | null, ctx: PortContext): { port: string; via: string | null } {
  let port = iface;
  const seen = new Set<string>();
  for (let i = 0; i < 8; i++) {
    if (seen.has(port)) break;
    seen.add(port);
    const parent = ctx.vlanParent.get(port);
    if (parent) { port = parent; continue; }
    if (ctx.bridges.has(port) && mac) {
      const learned = ctx.learnedOn.get(learnedKey(port, mac));
      if (learned && learned !== port) { port = learned; continue; }
    }
    break;
  }
  return { port, via: port === iface ? null : iface };
}

/** Whether reading the bridge host table could help any of these interfaces. */
export function needsHostTable(ifaces: string[], ctx: Omit<PortContext, 'learnedOn'>): boolean {
  return ifaces.some((name) => {
    let cur = name;
    for (let i = 0; i < 8; i++) {
      if (ctx.bridges.has(cur)) return true;
      const parent = ctx.vlanParent.get(cur);
      if (!parent) return false;
      cur = parent;
    }
    return false;
  });
}
