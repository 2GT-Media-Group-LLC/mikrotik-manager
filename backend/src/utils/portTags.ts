/**
 * Port tags (#590): named, colored tags kept in the manager and put on
 * device ports. Checks for what the API takes. Nothing here touches a router.
 */

/** The colors offered for a new tag, in order; any #rrggbb is taken. */
export const TAG_PALETTE = ['#f59e0b', '#c084fc', '#38bdf8', '#4ade80', '#f472b6', '#2dd4bf', '#facc15', '#fb7185'];

const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const PORT = /^[^\s";,]{1,64}$/;

export function tagName(v: unknown): string | { error: string } {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!NAME.test(s)) return { error: 'A tag name is 1 to 40 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit.' };
  return s;
}

export function tagColor(v: unknown): string | { error: string } {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!COLOR.test(s)) return { error: 'A tag color is #rrggbb.' };
  return s.toLowerCase();
}

/** A VLAN ID, 1 to 4094. */
export function vlanId(v: unknown): number | { error: string } {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 4094) return { error: 'A VLAN ID is 1 to 4094.' };
  return n;
}

/**
 * A bridge's name, as the router has it (#642): 1 to 64 characters, no
 * control characters. Not trimmed, since it has to match the name exactly.
 */
export function bridgeName(v: unknown): string | { error: string } {
  // eslint-disable-next-line no-control-regex
  if (typeof v !== 'string' || v.length < 1 || v.length > 64 || /[\x00-\x1f\x7f]/.test(v)) {
    return { error: 'A bridge name is 1 to 64 characters.' };
  }
  return v;
}

/** The next palette color no tag uses yet, else the first. */
export function nextTagColor(used: string[]): string {
  const taken = new Set(used.map((c) => c.toLowerCase()));
  return TAG_PALETTE.find((c) => !taken.has(c)) ?? TAG_PALETTE[0];
}

export interface PortTagChange { ports: string[]; add: number[]; remove: number[] }

/** Tags to add to and take off the chosen ports of one device. */
export function portTagChange(body: unknown): PortTagChange | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.ports) || b.ports.length === 0) return { error: 'Pick at least one port.' };
  if (b.ports.length > 512) return { error: 'At most 512 ports at a time.' };
  const ports = [...new Set(b.ports.map((p) => String(p).trim()))];
  if (!ports.every((p) => PORT.test(p))) return { error: 'ports must be interface names' };
  const ids = (v: unknown): number[] | null => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) return null;
    const n = v.map(Number);
    return n.every((x) => Number.isSafeInteger(x) && x > 0) ? [...new Set(n)] : null;
  };
  const add = ids(b.add); const remove = ids(b.remove);
  if (!add || !remove) return { error: 'add and remove must be lists of tag ids' };
  if (add.some((id) => remove.includes(id))) return { error: 'A tag can\'t be added and removed at once.' };
  if (add.length === 0 && remove.length === 0) return { error: 'Nothing to change' };
  return { ports, add, remove };
}
