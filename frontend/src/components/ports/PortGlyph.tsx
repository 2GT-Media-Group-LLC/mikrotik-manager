import { useId } from 'react';
import { classifyPort, portBasis, type PortLike } from '../../utils/portClass';

/**
 * Faceplate ports drawn as the hardware looks (#412, after Ron's mockup):
 * an RJ45 jack, an SFP cage, a QSFP28 or QSFP-DD cage, one lane of a cage
 * that's broken out, or a virtual port with no jack at all. All 32 high; the
 * width follows the kind. Colors come from the theme, so up ports take the
 * accent color.
 */
export type GlyphKind = 'rj45' | 'sfp' | 'qsfp' | 'qsfpdd' | 'lane' | 'virtual';
export type GlyphState = 'up' | 'down' | 'disabled';

export const GLYPH_WIDTH: Record<GlyphKind, number> = { rj45: 40, sfp: 40, virtual: 40, qsfp: 58, qsfpdd: 58, lane: 28 };
const HEIGHT = 32;
/** Drawn in a 32-high box and shown 1.3× that, so an RJ45 is 52 wide: bigger than the old 46px tiles. */
export const GLYPH_SCALE = 1.3;
const LINK = '#4ade80';

const gbps = (rate?: string | null): number => {
  const m = /([\d.]+)\s*([GM])/i.exec(rate ?? '');
  if (!m) return 0;
  return Number(m[1]) / (m[2].toUpperCase() === 'M' ? 1000 : 1);
};

/**
 * Which drawing a port gets. `wholeCage` is set when a QSFP cage shows as one
 * port: either a cage that isn't broken out, or one fast link using all its
 * lanes, which the faceplate draws as that lane.
 */
export function glyphKind(port: PortLike & { link_rate?: string | null; speed?: string | null }, wholeCage = false): GlyphKind {
  const id = classifyPort(port);
  if (id.kind === 'virtual') return 'virtual';
  if (id.kind === 'copper') return 'rj45';
  if (id.kind === 'sfp') return 'sfp';
  if (id.kind === 'qsfp-lane' && !wholeCage) return 'lane';
  // QSFP-DD (and QSFP56-DD) by name, or by a link no QSFP28 can carry.
  const dd = /dd/i.test(portBasis(port)) || gbps(port.link_rate ?? port.speed) >= 200;
  return dd ? 'qsfpdd' : 'qsfp';
}

/** What sits in a cage: a fiber module, a copper one with an RJ45 jack, or any other kind, such as a DAC. */
export type ModuleFace = 'fiber' | 'rj45' | 'plain';

/** Fiber or RJ45 by the module's connector, or null when it's neither or isn't known. */
export function moduleMedia(connector?: string | null): 'fiber' | 'rj45' | null {
  if (/^RJ-?45/i.test(connector ?? '')) return 'rj45';
  return /^(LC|SC|MPO|optical|multi-?fib)/i.test(connector ?? '') ? 'fiber' : null;
}

/**
 * The module to draw in a port's cage, link or not, or null for an empty cage,
 * a copper jack or a port the switch says nothing about.
 */
export function moduleFace(port: { sfp_present?: boolean | null; sfp_connector?: string | null }, kind: GlyphKind): ModuleFace | null {
  if (!port.sfp_present || (kind !== 'sfp' && kind !== 'qsfp' && kind !== 'qsfpdd')) return null;
  return (kind === 'sfp' && moduleMedia(port.sfp_connector)) || 'plain';
}

export default function PortGlyph({ kind, state, tone, watts, poe, powering, module }: {
  kind: GlyphKind;
  state: GlyphState;
  /** Errors or low optic light: the frame and the "!" take this color. */
  tone?: string | null;
  /** PoE draw; shown as a badge when above zero. */
  watts?: number;
  /** The port can supply PoE (#632): a bolt in the corner, yellow while it powers something. */
  poe?: boolean;
  /** It powers something now, where the draw isn't known (a UniFi port). */
  powering?: boolean;
  /** The module plugged into the cage, if any. */
  module?: ModuleFace | null;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const metal = `pm${uid}`, glow = `pg${uid}`;
  const W = GLYPH_WIDTH[kind], mid = W / 2;
  const up = state === 'up', off = state === 'disabled';
  const frame = tone ?? (up ? 'var(--accent)' : 'var(--port-frame-off)');
  const lo = up ? 'var(--port-metal-lo)' : 'var(--port-metal-off-lo)';
  const gold = up ? '#d4a94a' : '#7d6a45';

  const led = (cx: number, color: string) => (up ? (
    <g key={cx}>
      <circle cx={cx} cy={7.6} r={3.2} fill={color} opacity={0.35} filter={`url(#${glow})`} />
      <circle cx={cx} cy={7.6} r={1.7} fill={color} />
    </g>
  ) : <circle key={cx} cx={cx} cy={7.6} r={1.5} fill="var(--port-jack)" opacity={0.55} />);
  // The metal comes close to the frame, as on the unit: a lean border, not a mat.
  const shield = <rect x={2.5} y={2.5} width={W - 5} height={27} rx={2.6} fill={`url(#${metal})`} />;
  const sheen = (x: number, y: number, w: number) => <rect x={x} y={y} width={w} height={1} fill="#fff" opacity={0.07} />;
  const pads = (y: number, count: number, x0: number, x1: number) => Array.from({ length: count }, (_, i) => (
    <rect key={`${y}-${i}`} x={x0 + (i * (x1 - x0)) / (count - 1) - 0.5} y={y} width={1} height={2} rx={0.3} fill={gold} />
  ));

  // A plugged-in module fills the slot, so it reads apart from an empty cage without a link.
  const plugged = (x: number, y: number, w: number, h: number) => module && <>
    <rect x={x + 0.8} y={y + 0.8} width={w - 1.6} height={h - 1.6} rx={0.8} fill="var(--port-module)" />
    {module === 'fiber' && [-1, 1].map((side) => <g key={side}>
      <rect x={mid + side * 5.2 - 3.6} y={y + 2.8} width={7.2} height={h - 5.6} rx={0.8} fill="var(--port-jack)" />
      <circle cx={mid + side * 5.2} cy={y + h / 2} r={1.5} fill="#38bdf8" />
    </g>)}
    {module === 'rj45' && <>
      <path d={`M${mid - 6.5} ${y + 3.6} H${mid - 2.8} V${y + 2} H${mid + 2.8} V${y + 3.6} H${mid + 6.5} V${y + h - 1.8} H${mid - 6.5} Z`} fill="var(--port-jack)" />
      {Array.from({ length: 6 }, (_, i) => <rect key={i} x={mid - 4.9 + i * 1.8} y={y + h - 4.8} width={0.9} height={2.6} fill="#d4a94a" />)}
    </>}
    {module === 'plain' && <rect x={x + 4} y={y + 3.4} width={w - 8} height={h - 6.8} rx={0.8} fill="var(--port-jack)" />}
  </>;

  let body: React.ReactNode;
  if (kind === 'rj45') {
    // The jack: its opening with the latch notch on top, and eight contacts.
    body = <>
      {shield}
      <path d="M9 11.5 H15.5 V9.6 H24.5 V11.5 H31 V26 H9 Z" fill="var(--port-jack)" />
      {sheen(10.2, 12.6, 19.6)}
      {Array.from({ length: 8 }, (_, i) => <rect key={i} x={11.6 + i * 2.25} y={22.2} width={1} height={3.2} rx={0.3} fill={gold} />)}
      {led(7.4, LINK)}{led(32.6, 'var(--accent)')}
    </>;
  } else if (kind === 'sfp' || kind === 'lane') {
    // A cage: the slot, the pull tab under it, one link light. A lane is the narrow one.
    const inset = kind === 'lane' ? 6 : 7.5;
    const tab = kind === 'lane' ? 6 : 8;
    body = <>
      {shield}
      <rect x={inset} y={11} width={W - 2 * inset} height={12.5} rx={1} fill="var(--port-jack)" />
      {sheen(inset + 1.5, 12.4, W - 2 * inset - 3)}
      {plugged(inset, 11, W - 2 * inset, 12.5)}
      <rect x={mid - tab / 2} y={24.6} width={tab} height={1.8} rx={0.6} fill={lo} />
      {led(mid, LINK)}
    </>;
  } else if (kind === 'qsfp' || kind === 'qsfpdd') {
    // The wider cage. QSFP28 shows one row of contacts in the slot, QSFP-DD a second.
    const dd = kind === 'qsfpdd';
    body = <>
      {shield}
      <rect x={7} y={10.5} width={W - 14} height={13.5} rx={1.2} fill="var(--port-jack)" />
      {sheen(8.5, 11.8, W - 17)}
      {pads(dd ? 15.2 : 17.5, 12, 11, W - 11)}
      {dd && pads(19.6, 12, 11, W - 11)}
      {plugged(7, 10.5, W - 14, 13.5)}
      <rect x={mid - 7} y={25} width={14} height={1.8} rx={0.6} fill={lo} />
      {led(8, LINK)}{led(W - 8, 'var(--accent)')}
    </>;
  } else {
    // Virtual: no jack, three linked nodes.
    const c = up ? 'var(--accent)' : 'var(--ink-4)';
    body = <>
      <rect x={4} y={4} width={32} height={24} rx={2.2} fill="var(--surface-3)" />
      <path d="M13 21 L20 14 L27 21" stroke={c} strokeWidth={1.4} fill="none" />
      {[[13, 21], [20, 14], [27, 21]].map(([x, y]) => <circle key={x} cx={x} cy={y} r={2.4} fill={c} />)}
      {led(20, LINK)}
    </>;
  }

  return (
    <svg width={W * GLYPH_SCALE} height={HEIGHT * GLYPH_SCALE} viewBox={`0 0 ${W} ${HEIGHT}`} aria-hidden="true"
      style={{ overflow: 'visible', opacity: off ? 0.5 : 1, display: 'block' }}>
      <defs>
        <linearGradient id={metal} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={up ? 'var(--port-metal-hi)' : 'var(--port-metal-off-hi)'} />
          <stop offset="1" stopColor={lo} />
        </linearGradient>
        <filter id={glow} x="-2" y="-2" width="5" height="5"><feGaussianBlur stdDeviation="1.2" /></filter>
      </defs>
      {up && !tone && (
        <rect x={1} y={1} width={W - 2} height={30} rx={4.5} fill="none" stroke="var(--accent)" strokeWidth={3} opacity={0.22} filter={`url(#${glow})`} />
      )}
      <rect x={1} y={1} width={W - 2} height={30} rx={4.5} fill="var(--surface-2)" stroke={frame} strokeWidth={tone ? 2 : 1.5}
        strokeDasharray={off || kind === 'virtual' ? '3 2' : undefined} />
      {body}
      {tone && <>
        <circle cx={3} cy={3} r={5} fill={tone} stroke="var(--surface)" strokeWidth={1.2} />
        <text x={3} y={6.1} textAnchor="middle" fontSize={8.5} fontWeight={800} fill="var(--surface)" fontFamily="system-ui">!</text>
      </>}
      {(poe || (watts ?? 0) > 0) && (() => {
        const cx = W - 3, cy = 3, on = (watts ?? 0) > 0 || !!powering;
        return <>
          <circle cx={cx} cy={cy} r={5} fill={on ? '#f59e0b' : '#9ca3af'} stroke="var(--surface)" strokeWidth={1.2} />
          <path d={`M${cx + 0.9} ${cy - 3.4} L${cx - 2} ${cy + 0.7} H${cx - 0.1} L${cx - 0.9} ${cy + 3.4} L${cx + 2} ${cy - 0.7} H${cx + 0.1} Z`}
            fill={on ? '#1a1205' : '#ffffff'} />
        </>;
      })()}
      {watts && watts > 0 ? <>
        <rect x={W - 16} y={25} width={16} height={7} rx={2} fill="#f59e0b" />
        <text x={W - 8} y={30.3} textAnchor="middle" fontSize={5.6} fontWeight={800} fill="#1a1205" fontFamily="system-ui">{watts.toFixed(0)}W</text>
      </> : null}
    </svg>
  );
}
