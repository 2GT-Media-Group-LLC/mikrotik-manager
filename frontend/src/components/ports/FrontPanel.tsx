import { useId, type MouseEvent, type ReactNode } from 'react';
import { PORT_KIND_LETTER, type PortKind } from '../../utils/portVlanMode';
import type { FrontPanelShape, PanelArt, SocketShape } from '../../utils/frontPanels';
import type { SpeedBand } from '../../utils/portSpeedColors';
import type { GlyphState, ModuleFace } from './PortGlyph';
import { PortColorStrip } from './portColorStrip';
import type { SwitchPort } from '../../types';

/** A port in its socket, ready to draw. */
export interface PanelPortView {
  port: SwitchPort;
  state: GlyphState;
  title: string;
  /** The speed its link negotiated, which colors its lights; null without a link or a known speed. */
  speed?: SpeedBand | null;
  /** Errors or low optic light: the socket's edge and the "!" take this color. */
  tone?: string | null;
  module?: ModuleFace | null;
  /** Access, hybrid or trunk: the letter by the name. */
  kind?: PortKind | null;
  /** The color of the bond it's in. */
  bond?: string;
  selected: boolean; hovered: boolean;
  onClick: (e: MouseEvent) => void;
  onMouseEnter: () => void; onMouseLeave: () => void; onDoubleClick: () => void;
}

const GREEN = '#34d058', AMBER = '#fbbf24', GOLD = '#d4a94a';
/** Millimeters to a pixel of the port color strip, which is drawn for the page. */
const STRIP_SCALE = 0.28;
const MONO = 'Geist Mono, monospace';

type Box = Pick<SocketShape, 'x' | 'y' | 'w' | 'h'>;

/** What's in an SFP or QSFP cage: nothing, or a module, with its cable once there's a link. */
function CageInside({ x, y, w, h, module, up, ids }: Box & { module?: ModuleFace | null; up: boolean; ids: Ids }) {
  const mid = x + w / 2, cy = y + h / 2;
  if (!module) {
    // Empty: the cage's side walls, lit from outside, and its back in the dark.
    return <>
      <path d={`M${x} ${y} l1.5 1.3 v${h - 2.6} l-1.5 1.3 Z M${x + w} ${y} l-1.5 1.3 v${h - 2.6} l1.5 1.3 Z`} fill="var(--panel-cage)" opacity={0.28} />
      <rect x={x + 1.5} y={y + 1.3} width={w - 3} height={h - 2.6} fill="#000" opacity={0.35} />
    </>;
  }
  return <>
    <rect x={x + 0.35} y={y + 0.45} width={w - 0.7} height={h - 0.9} rx={0.4} fill={`url(#${ids.module})`} />
    {module === 'fiber' && [-3.05, 3.05].map((dx) => <g key={dx}>
      <rect x={mid + dx - 2.5} y={cy - 2.7} width={5} height={5.4} rx={0.4} fill="var(--panel-hole)" />
      {up ? <>
        <rect x={mid + dx - 2} y={cy - 2.2} width={4} height={4.4} rx={0.5} fill="#2f7fe0" />
        <rect x={mid + dx - 0.8} y={cy - 2.2} width={1.6} height={1.3} fill="#8fc1ff" />
        <circle cx={mid + dx} cy={cy + 0.6} r={1.05} fill="#0f2f5c" />
      </> : <circle cx={mid + dx} cy={cy} r={1} fill="#cfd6de" />}
    </g>)}
    {module === 'rj45' && <Jack x={mid - 5} y={y + 1} w={10} h={h - 2} up={up} />}
    {module === 'plain' && <>
      <rect x={x + 1.6} y={y + 1.7} width={w - 3.2} height={h - 3.4} rx={0.6} fill="var(--panel-hole)" opacity={0.75} />
      {up && <circle cx={mid} cy={cy} r={2.3} fill="#17191d" stroke="var(--panel-cage)" strokeWidth={0.5} />}
    </>}
  </>;
}

/** An RJ45 opening, latch side up, with its contacts or the plug that's in it. */
function Jack({ x, y, w, h, up }: Box & { up: boolean }) {
  const mid = x + w / 2, step = h * 0.17;
  const hole = `M${x} ${y + 2 * step} H${mid - w * 0.32} V${y + step} H${mid - w * 0.18} V${y} H${mid + w * 0.18} V${y + step} H${mid + w * 0.32} V${y + 2 * step} H${x + w} V${y + h} H${x} Z`;
  return <>
    <path d={hole} fill="var(--panel-hole)" />
    {up && <>
      <rect x={x + w * 0.05} y={y + 2.3 * step} width={w * 0.9} height={h - 2.5 * step} rx={0.4} fill="var(--panel-plug)" />
      <rect x={mid - w * 0.14} y={y + step * 0.7} width={w * 0.28} height={step * 2.2} rx={0.3} fill="var(--panel-plug)" />
      <rect x={mid - w * 0.24} y={y + h * 0.47} width={w * 0.48} height={h * 0.3} rx={0.5} fill="#3b6fb5" />
    </>}
    {Array.from({ length: 8 }, (_, i) => (
      <rect key={i} x={x + w * 0.14 + (i * w * 0.72) / 7.4} y={y + h - h * (up ? 0.17 : 0.3)} width={w * 0.045} height={h * (up ? 0.13 : 0.26)} fill={GOLD} opacity={up ? 1 : 0.75} />
    ))}
  </>;
}

interface Ids { module: string; glow: string; metal: string; face: string }

function Lamp({ x, y, shape, on, color = GREEN, blink, ids }: { x: number; y: number; shape: 'up' | 'down' | 'square'; on: boolean; color?: string; blink?: boolean; ids: Ids }) {
  const draw = (extra: object) => shape === 'square'
    ? <rect x={x - 1.2} y={y - 1.1} width={2.4} height={2.2} rx={0.3} {...extra} />
    : <path d={shape === 'up' ? `M${x - 1.2} ${y + 1.1} L${x} ${y - 1.2} L${x + 1.2} ${y + 1.1} Z` : `M${x - 1.2} ${y - 1.1} L${x} ${y + 1.2} L${x + 1.2} ${y - 1.1} Z`} {...extra} />;
  return on
    ? <>{draw({ fill: 'var(--panel-lamp)' })}<g className={blink ? 'panel-lamp-activity' : undefined}>{draw({ fill: color, opacity: 0.6, filter: `url(#${ids.glow})` })}{draw({ fill: color })}</g></>
    : draw({ fill: 'var(--panel-lamp)' });
}

function Socket({ s, box, view, label, ids }: { s: SocketShape; box: Box; view: PanelPortView | null; label: string; ids: Ids }) {
  const { x, y, w, h } = box;
  const lit = view?.speed?.color ?? GREEN;
  const up = view?.state === 'up', off = view?.state === 'disabled';
  const lx = s.lx + (x + w / 2) - (s.x + s.w / 2);
  const top = Math.min(y, s.ly - 3.4), bottom = Math.max(y + h, s.ly + 1);
  // Over the socket and its name: what a click lands on, and what a selection marks.
  const chars = label.length + (view?.kind ? 1.3 : 0);
  const between = s.leds?.some((l) => Math.abs(l.y - s.ly) < 2);
  // The port color strip lies along the socket's edge, on the side of its name unless the lights are there.
  const above = s.ly < s.y && !(s.leds && s.leds[0].y < s.y);
  const hit = { x: x - 0.45, y: top - 0.4, width: w + 0.9, height: bottom - top + 0.8, rx: 1 };
  return (
    <g onClick={view?.onClick} onMouseEnter={view?.onMouseEnter} onMouseLeave={view?.onMouseLeave} onDoubleClick={view?.onDoubleClick}
      data-port={view?.port.name ?? s.key} style={{ cursor: view ? 'pointer' : undefined }}>
      <title>{view?.title ?? 'Serial console, not a network port'}</title>
      <g opacity={off ? 0.45 : 1}>
        <g transform={s.flip ? `matrix(1 0 0 -1 0 ${2 * y + h})` : undefined}>
          {s.kind === 'rj45' ? <>
            <rect x={x} y={y} width={w} height={h} rx={0.5} fill={`url(#${ids.metal})`} />
            <Jack x={x + 1.5} y={y + 0.8} w={w - 3} h={h - 1.6} up={up} />
            {/* The left light flickers with traffic, the right one is steady with a link. */}
            {view && [[x + 0.6, lit], [x + w - 2.8, AMBER]].map(([cx, color], i) => (
              <Lamp key={cx} x={Number(cx) + 1.1} y={y + 1.5} shape="square" on={up} color={String(color)} blink={i === 0} ids={ids} />
            ))}
          </> : <>
            <rect x={x} y={y} width={w} height={h} rx={0.4} fill="var(--panel-hole)" />
            <CageInside x={x} y={y} w={w} h={h} module={view?.module} up={up} ids={ids} />
            {/* The cage's latch, on the side the release tab is. */}
            <rect x={x + w / 2 - Math.min(2.2, w / 3)} y={y + h - 0.5} width={Math.min(4.4, w / 1.5)} height={0.9} rx={0.2} fill="var(--panel-cage)" />
          </>}
        </g>
        <rect x={x} y={y} width={w} height={h} rx={0.5} fill="none" stroke={view?.tone ?? 'var(--panel-rim)'} strokeWidth={view?.tone ? 1 : 0.35}
          strokeDasharray={off ? '1.4 1' : undefined} />
        {s.leds?.map((l) => (
          <g key={l.x}>
            <Lamp x={l.x + lx - s.lx} y={l.y} shape={l.shape} on={up && (!l.speed || l.speed === view?.speed?.label)}
              color={l.shape === 'square' && !l.speed ? GREEN : lit} ids={ids} />
            {l.shape === 'square' && <text x={l.x} y={l.y - 2.1} textAnchor="middle" fontFamily={MONO} fontSize={2.3} fill="var(--panel-print)">{l.speed ?? 'ACT'}</text>}
          </g>
        ))}
      </g>
      <text x={lx} y={s.ly} textAnchor="middle" fontFamily={MONO} fontSize={chars > 8 ? 2.5 : chars > 7 ? 2.8 : chars > 5 || (chars > 3 && between) ? 3 : 3.7} fontWeight={up ? 700 : 500}
        fill={s.red ? 'var(--panel-print-red)' : up ? 'var(--panel-print-strong)' : 'var(--panel-print)'}>{label}{view?.kind && (
          <tspan dx={0.8} fontWeight={700} fill="var(--accent)">{PORT_KIND_LETTER[view.kind]}</tspan>
        )}</text>
      {view?.tone && <>
        <circle cx={x + 0.6} cy={y + 0.6} r={2} fill={view.tone} />
        <text x={x + 0.6} y={y + 1.8} textAnchor="middle" fontSize={3.4} fontWeight={800} fill="var(--surface)" fontFamily="system-ui">!</text>
      </>}
      {view && <rect {...hit} fill={view.selected ? 'var(--accent)' : view.bond ?? 'var(--ink)'} fillOpacity={view.selected ? 0.25 : view.bond ? 0.18 : view.hovered ? 0.08 : 0}
        stroke={view.selected ? 'var(--accent)' : view.bond ?? 'none'} strokeWidth={0.7} />}
      {view && (
        <g transform={`translate(${x + 1} ${above ? y - 1.7 : y + h - 1.7}) scale(${STRIP_SCALE})`}>
          <foreignObject width={(w - 2) / STRIP_SCALE} height={9} style={{ overflow: 'visible' }}>
            <PortColorStrip port={view.port.name} link={view.port} width={(w - 2) / STRIP_SCALE} />
          </foreignObject>
        </g>
      )}
    </g>
  );
}

function Art({ a, ids }: { a: PanelArt; ids: Ids }): ReactNode {
  switch (a.kind) {
    case 'bay': return <rect x={a.x} y={a.y} width={a.w} height={a.h} rx={0.6} fill={`url(#${ids.metal})`} stroke="var(--panel-rim)" strokeWidth={0.4} />;
    case 'text': return (
      <text x={a.x} y={a.y} textAnchor={a.anchor ?? 'middle'} fontFamily={MONO} fontSize={a.size ?? 3} fill={a.red ? 'var(--panel-print-red)' : 'var(--panel-print)'}
        transform={a.vertical ? `rotate(-90 ${a.x} ${a.y})` : undefined}>{a.text}</text>
    );
    case 'frame': return <rect x={a.x} y={a.y} width={a.w} height={a.h} rx={0.8} fill="none" stroke="var(--panel-print)" strokeWidth={0.4} />;
    case 'line': return <rect x={a.x} y={a.y} width={a.w} height={0.35} fill={a.red ? 'var(--panel-print-red)' : 'var(--panel-print)'} />;
    case 'slot': return <line x1={a.x + Math.max(0, a.dx)} y1={a.y} x2={a.x + Math.max(0, -a.dx)} y2={a.y + a.h} stroke="var(--panel-hole)" strokeWidth={a.w} strokeLinecap="butt" />;
    case 'cut': return <path transform={`translate(${a.x} ${a.y})`} d={a.d} fill="var(--panel-hole)" />;
    case 'recess': return <path transform={`translate(${a.x} ${a.y})`} d={a.d} fill="var(--panel-print)" fillOpacity={0.13} stroke="var(--panel-print)" strokeOpacity={0.45} strokeWidth={0.3} />;
    case 'button': return <circle cx={a.x} cy={a.y} r={1.9} fill="var(--panel-hole)" stroke="var(--panel-rim)" strokeWidth={0.5} />;
    case 'usb': return <>
      <rect x={a.x} y={a.y} width={a.w} height={a.h} rx={0.4} fill="var(--panel-hole)" stroke="var(--panel-cage)" strokeWidth={0.7} />
      <rect x={a.x + 1.5} y={a.y + 1.6} width={2.1} height={a.h - 3.2} fill="var(--panel-cage)" />
    </>;
  }
}

/**
 * A switch's front, to scale (see utils/frontPanels). `viewsOf` gives the
 * ports in a socket: one, a broken-out cage's lanes, or none for the console.
 */
export default function FrontPanel({ shape, model, scale, viewsOf }: {
  shape: FrontPanelShape; model: string; scale: number; viewsOf: (key: string) => PanelPortView[];
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const ids: Ids = { module: `fm${uid}`, glow: `fg${uid}`, metal: `ft${uid}`, face: `ff${uid}` };
  const { width: W, height: H } = shape;
  const grad = (id: string, from: string, to: string) => (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={from} /><stop offset="1" stopColor={to} /></linearGradient>
  );
  return (
    <svg data-plate width={W * scale} height={H * scale} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', flexShrink: 0, userSelect: 'none' }}>
      <defs>
        {grad(ids.face, 'var(--panel-face-hi)', 'var(--panel-face-lo)')}
        {grad(ids.metal, 'var(--panel-metal-hi)', 'var(--panel-metal-lo)')}
        {grad(ids.module, 'var(--panel-module-hi)', 'var(--panel-module-lo)')}
        <filter id={ids.glow} x="-1.5" y="-1.5" width="4" height="4"><feGaussianBlur stdDeviation="0.9" /></filter>
      </defs>
      <rect x={0.3} y={0.3} width={W - 0.6} height={H - 0.6} rx={1.4} fill={`url(#${ids.face})`} stroke="var(--panel-edge)" strokeWidth={0.6} />
      <rect x={1} y={0.8} width={W - 2} height={0.4} fill="#fff" opacity="var(--panel-shine)" />
      {shape.art.map((a, i) => <Art key={i} a={a} ids={ids} />)}
      <text x={shape.name.x} y={shape.name.y} textAnchor="end" fontFamily={MONO} fontSize={shape.name.size} fontWeight={600} fill="var(--panel-print-strong)">{model}</text>
      {shape.sockets.map((s) => {
        const views = viewsOf(s.key);
        if (views.length <= 1) return <Socket key={s.key} s={s} box={s} view={views[0] ?? null} label={s.label} ids={ids} />;
        const w = s.w / views.length;
        return views.map((v, i) => (
          <Socket key={v.port.name} s={{ ...s, leds: s.leds?.slice(0, 1).map((l) => ({ ...l, x: s.x + s.w / 2 })) }}
            box={{ x: s.x + i * w, y: s.y, w, h: s.h }} view={v} label={`${i + 1}`} ids={ids} />
        ));
      })}
    </svg>
  );
}
