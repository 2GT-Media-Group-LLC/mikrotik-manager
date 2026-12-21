import type { BridgeVlanEntry } from '../types';

/** Colors picked for VLAN IDs, which win over the ones worked out from the ID. */
export type VlanColors = ReadonlyMap<number, string>;

/**
 * Port colors by VLAN (#590). Each VLAN ID has one color everywhere, so VLAN
 * 20 looks the same on every device; VLAN 1, the default nearly every port
 * has, is a plain grey so it doesn't drown out the rest. A color picked for
 * the VLAN replaces the worked-out one.
 */
export function vlanColor(id: number, picked?: VlanColors): string {
  return picked?.get(id) ?? defaultVlanColor(id);
}

/** The color a VLAN has when none was picked for it. */
export function defaultVlanColor(id: number): string {
  // A mid grey: it has to show on the light faceplate as well as the dark one.
  if (id === 1) return '#94a3b8';
  // The golden angle spreads neighboring IDs (10, 20, 30) far apart on the
  // wheel; three lightness steps keep IDs whose hues land close apart.
  const hue = Math.round((id * 137.508) % 360);
  const light = [50, 63, 76][id % 3];
  return `hsl(${hue} 75% ${light}%)`;
}

/** A color as #rrggbb, for a color input: #rrggbb as it is, hsl(h s% l%) converted. */
export function toHex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase();
  const m = /^hsl\((\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\)$/.exec(color);
  if (!m) return '#000000';
  const h = Number(m[1]) / 360; const sat = Number(m[2]) / 100; const l = Number(m[3]) / 100;
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  const ch = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    const v = x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${ch(h + 1 / 3)}${ch(h)}${ch(h - 1 / 3)}`;
}

/** The API's { "20": "#38bdf8" } as a map. */
export function vlanColorMap(colors: Record<string, string> | undefined): VlanColors {
  return new Map(Object.entries(colors ?? {}).map(([k, v]) => [Number(k), v] as [number, string]).filter(([k]) => Number.isInteger(k)));
}

export type Dot1xVlanSource = 'radius' | 'guest' | 'reject' | 'server-fail';

export interface PortVlans {
  /** The VLAN untagged frames go into; null on a tagged-only trunk. */
  native: number | null;
  /** VLANs the port carries tagged, sorted. */
  tagged: number[];
  /**
   * The VLAN 802.1X put the port in (#656): from RADIUS, or the guest, reject
   * or server-fail VLAN. It can differ from the native VLAN, which is what's
   * configured.
   */
  dot1x?: { vlan: number; source: Dot1xVlanSource } | null;
}

const ids = (list: string[] | undefined): number[] =>
  [...new Set((list ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);

/**
 * What a bridge port carries, for its strip. Null when it isn't in a bridge,
 * or its bridge doesn't filter VLANs (then every VLAN passes as it comes, and
 * there's nothing port-specific to show).
 */
export function portVlans(info: BridgeVlanEntry | null | undefined, vlanFiltering: boolean | null): PortVlans | null {
  if (!info?.bridge || vlanFiltering === false) return null;
  const taggedOnly = info.config_json?.['frame-types'] === 'admit-only-vlan-tagged';
  const native = taggedOnly ? null : (info.pvid ?? 1);
  const d = info.dot1x_vlan_id;
  const dot1x = d != null && Number.isInteger(d) && d >= 1 && d <= 4094 ? { vlan: d, source: info.dot1x_vlan_source ?? 'radius' } : null;
  return { native, tagged: ids(info.tagged_vlan_ids).filter((n) => n !== native), ...(dot1x ? { dot1x } : {}) };
}

/**
 * A bridge port's horizon (#643), from the row RouterOS printed: its number,
 * or null when it has none ("none") or isn't in a bridge. Ports that share a
 * horizon don't forward to each other.
 */
export function portHorizon(info: BridgeVlanEntry | null | undefined): number | null {
  const h = info?.config_json?.horizon;
  return h && /^\d+$/.test(h) ? Number(h) : null;
}
