import { createContext, useContext, type CSSProperties } from 'react';
import { PORT_KIND_LETTER, type PortKind } from '../../utils/portVlanMode';
import { speedBand, speedTitle, type PortSpeed } from '../../utils/portSpeedColors';
import { vlanColor, type PortVlans, type VlanColors } from '../../utils/portVlanColors';

/**
 * Port colors on the faceplate (#590): with a device's Port colors set to
 * Tags or VLANs, each port gets a strip of light under it, like
 * Etherlighting. Tags are kept in the manager; nothing here reaches the router.
 */
export interface StripTag { name: string; color: string }
export type PortColorMode = 'off' | 'tags' | 'vlans' | 'bridges' | 'dot1x' | 'speed';
export const PORT_COLOR_MODES: { mode: PortColorMode; label: string; title: string }[] = [
  { mode: 'off', label: 'Off', title: 'No port colors' },
  { mode: 'tags', label: 'Tags', title: 'Color ports by their tags (Tags… on selected ports)' },
  { mode: 'vlans', label: 'VLANs', title: 'Color ports by their native VLAN, with a tick per tagged VLAN' },
  { mode: 'speed', label: 'Speed', title: 'Color ports by the speed they are linked at' },
  { mode: 'bridges', label: 'Bridges', title: 'Color ports by the bridge they are in (#631)' },
  { mode: 'dot1x', label: '802.1X', title: 'Light the ports 802.1X authenticates (#631)' },
];

/** Colors picked for bridge names (#642), which win over the worked-out ones. */
export type BridgeColors = ReadonlyMap<string, string>;

/**
 * A bridge's color: the one picked for its name, else one worked out from
 * the name, so "bridge" is the same color on every switch, and the bridges on
 * one switch are usually told apart.
 */
const BRIDGE_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6', '#ec4899', '#84cc16'];
export function bridgeColor(name: string, picked?: BridgeColors): string {
  return picked?.get(name) ?? defaultBridgeColor(name);
}

/** The color a bridge has when none was picked for it. */
export function defaultBridgeColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return BRIDGE_COLORS[h % BRIDGE_COLORS.length];
}
export const DOT1X_COLOR = '#22c55e';

export interface PortColorContextValue {
  mode: PortColorMode;
  tagsByPort: Record<string, StripTag[]>;
  /** Null for a port not in a VLAN-filtering bridge. */
  vlansByPort: Record<string, PortVlans | null>;
  /** Access, hybrid or trunk (#735), shown whatever the mode. Null for a port not in a VLAN-filtering bridge. */
  kindsByPort?: Record<string, PortKind | null>;
  vlanNames: Map<number, string>;
  /** Colors picked for VLAN IDs, shared by every device. */
  vlanColors?: VlanColors;
  /** The bridge each port is in (a bond's members take the bond's), or null. */
  bridgesByPort?: Record<string, string | null>;
  /** Colors picked for bridge names, shared by every device. */
  bridgeColors?: BridgeColors;
  /** The ports an 802.1X server runs on; undefined while it's read. vlansByPort says which VLAN it put each in (#656). */
  dot1xPorts?: Set<string>;
}

export const PortColorContext = createContext<PortColorContextValue>({ mode: 'off', tagsByPort: {}, vlansByPort: {}, vlanNames: new Map() });

export const PORT_KINDS: PortKind[] = ['access', 'hybrid', 'trunk'];
export const PORT_KIND_TITLE: Record<PortKind, string> = {
  access: 'Access: one VLAN, untagged',
  hybrid: 'Hybrid: tagged VLANs, plus one untagged',
  trunk: 'Trunk: tagged VLANs only',
};

/** The small A, H or T on a port (#735). */
export function PortKindLetter({ kind, style }: { kind: PortKind | null; style?: CSSProperties }) {
  if (!kind) return null;
  return (
    <span aria-label={`${kind} port`} style={{
      fontFamily: 'Geist Mono, monospace', fontSize: 11, fontWeight: 700, lineHeight: 1, ...style, color: style?.color ?? 'var(--accent)',
    }}>{PORT_KIND_LETTER[kind]}</span>
  );
}

const UNTAGGED = 'var(--surface-3)';
const MORE = '#64748b';
const NO_NATIVE = '#475569';
const MAX_TICKS = 4;

/**
 * The strip's pieces in Tags mode: one per tag up to three; with more, the
 * first two and a grey piece standing for the rest. An untagged port gets one
 * dark piece.
 */
export function stripPieces(colors: string[]): { color: string; lit: boolean }[] {
  if (colors.length === 0) return [{ color: UNTAGGED, lit: false }];
  if (colors.length <= 3) return colors.map((color) => ({ color, lit: true }));
  return [{ color: colors[0], lit: true }, { color: colors[1], lit: true }, { color: MORE, lit: false }];
}

const glow = (c: string) => `0 0 6px color-mix(in srgb, ${c} 75%, transparent)`;

/** "10 Cameras", or "10" when the VLAN has no name. */
const named = (id: number, names: Map<number, string>) => (names.get(id) ? `${id} ${names.get(id)}` : String(id));

const DOT1X_HOW: Record<string, string> = {
  radius: 'from RADIUS',
  guest: 'its guest VLAN, the device didn’t answer 802.1X',
  reject: 'its reject VLAN, RADIUS refused the device',
  'server-fail': 'its server-down VLAN, RADIUS didn’t answer',
};

/** Where 802.1X put the port's device (#656), or null when it didn't. */
export function dot1xVlanTitle(v: PortVlans | null, names: Map<number, string> = new Map()): string | null {
  const d = v?.dot1x;
  if (!d) return null;
  const pvid = d.vlan === v?.native ? ' (the port’s PVID)' : '';
  return `802.1X put the device in VLAN ${named(d.vlan, names)}${pvid}: ${DOT1X_HOW[d.source] ?? DOT1X_HOW.radius}`;
}

/** True when 802.1X put the port's device in a VLAN other than its native one. */
export const dot1xMoved = (v: PortVlans | null): boolean => !!v?.dot1x && v.dot1x.vlan !== v.native;

/** What a port's VLAN strip says, for its hover text. */
export function vlanStripTitle(v: PortVlans | null, names: Map<number, string> = new Map()): string {
  if (!v) return 'Not in a VLAN-filtering bridge';
  const parts = [v.native == null ? 'Tagged only' : `Native VLAN ${named(v.native, names)}`];
  if (v.tagged.length) parts.push(`tagged ${v.tagged.map((t) => named(t, names)).join(', ')}`);
  const d = dot1xVlanTitle(v, names);
  if (d) parts.unshift(d);
  return parts.join(' · ');
}

/** The strip under one port, or nothing while the device's Port colors are off. `link` is its link state and rate, for Speed. */
export function PortColorStrip({ port, link, width }: { port: string; link: PortSpeed; width: number }) {
  const { mode, tagsByPort, vlansByPort, vlanNames, vlanColors, bridgesByPort, bridgeColors, dot1xPorts } = useContext(PortColorContext);
  if (mode === 'off') return null;

  // One plain strip: the port's bridge, or whether 802.1X guards it (#631).
  if (mode === 'bridges' || mode === 'dot1x') {
    const bridge = bridgesByPort?.[port] ?? null;
    const on = mode === 'bridges' ? !!bridge : !!dot1xPorts?.has(port);
    const color = !on ? UNTAGGED : mode === 'bridges' ? bridgeColor(bridge!, bridgeColors) : DOT1X_COLOR;
    const d1x = mode === 'dot1x' && on ? dot1xVlanTitle(vlansByPort[port] ?? null, vlanNames) : null;
    const title = mode === 'bridges' ? (bridge ? `Bridge ${bridge}` : 'Not in a bridge')
      : !dot1xPorts ? 'Reading 802.1X…' : on ? `802.1X authenticates this port${d1x ? ` · ${d1x}` : ''}` : 'No 802.1X on this port';
    return (
      <div title={title} aria-label={title} style={{ display: 'flex', width, height: 4, flexShrink: 0 }}>
        <span style={{ flex: 1, borderRadius: 2, background: color, boxShadow: on ? glow(color) : undefined }} />
      </div>
    );
  }

  if (mode === 'speed') {
    const color = speedBand(link)?.color;
    const title = speedTitle(link);
    return (
      <div title={title} aria-label={title} style={{ display: 'flex', width, height: 4, flexShrink: 0 }}>
        <span style={{ flex: 1, borderRadius: 2, background: color ?? UNTAGGED, boxShadow: color ? glow(color) : undefined }} />
      </div>
    );
  }

  if (mode === 'vlans') {
    const v = vlansByPort[port] ?? null;
    const base = !v ? UNTAGGED : v.native == null ? NO_NATIVE : vlanColor(v.native, vlanColors);
    const lit = !!v && v.native != null;
    const ticks = v?.tagged ?? [];
    const title = vlanStripTitle(v, vlanNames);
    // 802.1X put the device in another VLAN (#656): the strip lights in that
    // VLAN's color, with a short unlit piece in the native VLAN's color first,
    // so what's configured and what's in use both show.
    const moved = dot1xMoved(v) ? vlanColor(v!.dot1x!.vlan, vlanColors) : null;
    return (
      <div title={title} aria-label={title} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, width, flexShrink: 0 }}>
        {moved ? (
          <span data-dot1x-vlan={v!.dot1x!.vlan} style={{ display: 'flex', gap: 2, width: '100%', height: 4 }}>
            <span style={{ flex: 1, borderRadius: 2, background: base }} />
            <span style={{ flex: 3, borderRadius: 2, background: moved, boxShadow: glow(moved) }} />
          </span>
        ) : (
          <span style={{ display: 'block', width: '100%', height: 4, borderRadius: 2, background: base, boxShadow: lit ? glow(base) : undefined }} />
        )}
        <span style={{ display: 'flex', gap: 2, height: 3, alignItems: 'center' }}>
          {ticks.slice(0, MAX_TICKS).map((t) => (
            <span key={t} style={{ display: 'block', width: 6, height: 3, borderRadius: 2, background: vlanColor(t, vlanColors) }} />
          ))}
          {ticks.length > MAX_TICKS && (
            <span className="mono" style={{ fontSize: 8, lineHeight: '3px', color: 'var(--ink-3)' }}>+{ticks.length - MAX_TICKS}</span>
          )}
        </span>
      </div>
    );
  }

  const tags = tagsByPort[port] ?? [];
  const pieces = stripPieces(tags.map((t) => t.color));
  const title = tags.length ? `Tags: ${tags.map((t) => t.name).join(', ')}` : 'No tags';
  return (
    <div title={title} aria-label={tags.length ? title : undefined} style={{ display: 'flex', gap: 2, width, height: 4, flexShrink: 0 }}>
      {pieces.map((p, i) => (
        <span key={i} style={{ flex: 1, borderRadius: 2, background: p.color, boxShadow: p.lit ? glow(p.color) : undefined }} />
      ))}
    </div>
  );
}
