/**
 * Each bond gets its own colour, shared by the bond's tile, its members on the
 * faceplate and their tags in the port list, so the ports of one bond read as
 * a group. Not green, red or amber-orange: those already mean up, down and
 * problems on the faceplate.
 */
export const BOND_COLORS = ['#8b5cf6', '#06b6d4', '#ec4899', '#6366f1', '#14b8a6', '#d946ef', '#0ea5e9', '#a855f7'];

export interface BondLike { name: string; type?: string | null; config_json?: Record<string, unknown> | null }

/** Member port name → bond name, from each bond's `slaves`. */
export function bondMembers(ports: BondLike[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of ports) {
    if (b.type !== 'bond') continue;
    String(b.config_json?.['slaves'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      .forEach((s) => out.set(s, b.name));
  }
  return out;
}

/** Bond name → colour, in name order so a bond's colour is the same on every visit. */
export function bondColors(ports: BondLike[]): Map<string, string> {
  const names = ports.filter((p) => p.type === 'bond').map((p) => p.name).sort((a, b) => a.localeCompare(b));
  return new Map(names.map((n, i) => [n, BOND_COLORS[i % BOND_COLORS.length]]));
}
