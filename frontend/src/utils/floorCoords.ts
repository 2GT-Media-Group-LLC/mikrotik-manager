/**
 * Where a pin sits on a floor. On an uploaded plan a position is a fraction of
 * its width and height (0,0 top left), so a replacement plan of the same shape
 * keeps everything in place; the map draws the plan in pixels, with y up. On a
 * satellite floor a position is longitude (x) and latitude (y).
 */
export type FloorKind = 'image' | 'satellite';

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A stored position as map coordinates ([lat, lng]: on a plan, pixels up and across). */
export function toMapPoint(kind: FloorKind, x: number, y: number, size?: { width: number; height: number } | null): [number, number] {
  if (kind === 'satellite') return [y, x];
  const w = size?.width ?? 1, h = size?.height ?? 1;
  return [(1 - y) * h, x * w];
}

/** Map coordinates as a position to store, kept on the plan. */
export function fromMapPoint(kind: FloorKind, lat: number, lng: number, size?: { width: number; height: number } | null): { x: number; y: number } {
  if (kind === 'satellite') {
    const x = lng >= -180 && lng <= 180 ? lng : ((((lng + 180) % 360) + 360) % 360) - 180;
    return { x, y: Math.min(85, Math.max(-85, lat)) };
  }
  const w = size?.width ?? 1, h = size?.height ?? 1;
  return { x: clamp01(lng / w), y: clamp01(1 - lat / h) };
}
