import type { GraphNode } from './topologyGraph';

interface XY { x: number; y: number }

/**
 * Where each card goes on screen. One already on screen stays put. A new one
 * (hosts shown by opening their chip, #367) goes where the layout puts it
 * relative to what it hangs from, measured from where that is on screen now,
 * not where the layout would put it. Opening a chip widens its part of the
 * tree, so the layout moves the chip; the chip stays where it is, and its
 * hosts went under the moved one, across the map. One placed by hand keeps
 * its saved place.
 */
export function placeNew(nodes: GraphNode[], here: Map<string, XY>): (id: string) => XY {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const done = new Map<string, XY>();
  const place = (id: string, depth: number): XY => {
    const hit = done.get(id) ?? here.get(id);
    if (hit) return hit;
    const n = byId.get(id);
    if (!n) return { x: 0, y: 0 };
    const p = n.parent ? byId.get(n.parent) : undefined;
    let out: XY = { x: n.x, y: n.y };
    // One placed by hand keeps its saved place.
    if (p && !n.pinned && depth < 64) {
      const at = place(p.id, depth + 1);
      out = { x: at.x + (n.x - p.x), y: at.y + (n.y - p.y) };
    }
    done.set(id, out);
    return out;
  };
  return (id) => place(id, 0);
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Room for cards that just appeared (#522): opening a hosts or clients chip
 * puts its cards under the chip, where they could land on cards already on
 * screen. Each card in the new cards' row band moves sideways out of the way,
 * those on the right further right and those on the left further left, by as
 * much as the worst overlap on that side, so a row keeps its spacing. Cards
 * outside the band, and those in `keep` (what the new cards hang from), stay.
 * Returns how far each moved card goes.
 */
export function makeRoom(added: Rect[], existing: Map<string, Rect>, keep: Set<string>, gap = 24): Map<string, XY> {
  const moves = new Map<string, XY>();
  if (added.length === 0) return moves;
  const minX = Math.min(...added.map((r) => r.x)) - gap;
  const maxX = Math.max(...added.map((r) => r.x + r.w)) + gap;
  const minY = Math.min(...added.map((r) => r.y)) - gap;
  const maxY = Math.max(...added.map((r) => r.y + r.h)) + gap;
  const mid = (minX + maxX) / 2;
  const inBand = (r: Rect) => r.y < maxY && r.y + r.h > minY;
  let right = 0;
  let left = 0;
  for (const [id, r] of existing) {
    if (keep.has(id) || !inBand(r) || r.x >= maxX || r.x + r.w <= minX) continue;
    if (r.x + r.w / 2 >= mid) right = Math.max(right, maxX - r.x);
    else left = Math.max(left, r.x + r.w - minX);
  }
  if (right === 0 && left === 0) return moves;
  for (const [id, r] of existing) {
    if (keep.has(id) || !inBand(r)) continue;
    const onRight = r.x + r.w / 2 >= mid;
    if (onRight && right > 0) moves.set(id, { x: right, y: 0 });
    else if (!onRight && left > 0) moves.set(id, { x: -left, y: 0 });
  }
  return moves;
}

/** A card's size before it has been drawn: clients and chips are smaller than devices. */
export function estimatedSize(kind: string): { w: number; h: number } {
  if (kind === 'client') return { w: 170, h: 44 };
  if (kind === 'clientGroup') return { w: 150, h: 40 };
  return { w: 220, h: 80 };
}
