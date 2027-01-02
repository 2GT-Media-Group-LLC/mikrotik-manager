/**
 * Front panels drawn to scale: where every socket is on the box, in
 * millimeters from its top left corner, measured on MikroTik's own front
 * photos against the size in the specifications.
 *
 * A socket's key is the factory name of its port (`sfp1`) or QSFP cage
 * (`qsfpplus1`), `combo1-sfp` or `combo1-copper` for the two sockets of a
 * combo port, or `console`.
 */
import { portBasis } from './portClass';
import { cageTiles, type LaneState } from './faceplateModels';

export type SocketKind = 'sfp' | 'rj45' | 'qsfp';

export interface PanelLed {
  x: number; y: number; shape: 'up' | 'down' | 'square';
  /** Printed beside a light that's only lit at that speed, as `10G`. */
  speed?: string;
}

export interface SocketShape {
  key: string;
  kind: SocketKind;
  /** The opening. */
  x: number; y: number; w: number; h: number;
  /** The lower of two stacked sockets, mounted upside down. */
  flip?: boolean;
  /** The printed name, centered on `lx`, with its baseline at `ly`. */
  label: string; lx: number; ly: number;
  /** Named in red on the box, as the CRS310 does for SFP+. */
  red?: boolean;
  /** Its link lights, where the box has them outside the socket. */
  leds?: PanelLed[];
}

/** Everything on the panel that isn't a socket. */
export type PanelArt =
  /** The metal the sockets of a block sit in. */
  | { kind: 'bay'; x: number; y: number; w: number; h: number }
  | { kind: 'text'; x: number; y: number; text: string; size?: number; anchor?: 'start' | 'end'; vertical?: boolean; red?: boolean }
  | { kind: 'frame'; x: number; y: number; w: number; h: number }
  | { kind: 'line'; x: number; y: number; w: number; red?: boolean }
  /** A cooling slot, slanted: `dx` is how far its top is from its bottom. */
  | { kind: 'slot'; x: number; y: number; h: number; dx: number; w: number }
  /** An outline in its own millimeters from x, y: cut through the metal, or pressed into it. */
  | { kind: 'cut' | 'recess'; x: number; y: number; d: string }
  | { kind: 'button'; x: number; y: number }
  | { kind: 'usb'; x: number; y: number; w: number; h: number };

export interface FrontPanelShape {
  width: number;
  height: number;
  sockets: SocketShape[];
  art: PanelArt[];
  /** Where the model's name is printed: its right edge and baseline. */
  name: { x: number; y: number; size: number };
}

const U = 44;
/** An SFP cage's opening, and the distance from one cage to the next. */
const SFP_W = 13.3, SFP_H = 9.4, SFP_PITCH = 14.4;
const TOP = 9.6, BOTTOM = 25.2;

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

interface Part { sockets: SocketShape[]; art: PanelArt[] }

const isPlus = (key: string) => key.startsWith('sfp-sfpplus');
/** The full speed of a cage, which its second light stands for. */
const cageSpeed = (key: string) => (isPlus(key) ? '10G' : '1G');

/** Stacked SFP cages, 2 4 6 8 over 1 3 5 7, with their lights between the rows: ▲▼ in a
 * column of SFP, one per port, and ▼▲▼▲ in one of SFP+, the second of each port lit at full speed only. */
function stackedSfp(x: number, names: [key: string, label: string][], type?: string, typeOnLeft = false): Part {
  const columns = names.length / 2;
  const w = columns * SFP_PITCH;
  return {
    art: [
      { kind: 'bay', x, y: TOP - 0.7, w: w + 0.3, h: BOTTOM + SFP_H - TOP + 1.4 },
      ...(type ? [{ kind: 'text' as const, x: typeOnLeft ? x - 1.4 : x + w + 3.2, y: U / 2, text: type, size: 2.6, vertical: true }] : []),
    ],
    sockets: names.map(([key, label], i) => {
      const upper = i % 2 === 1;
      const sx = x + 0.7 + Math.floor(i / 2) * SFP_PITCH, mid = sx + SFP_W / 2;
      return {
        key, kind: 'sfp', x: sx, y: upper ? TOP : BOTTOM, w: SFP_W, h: SFP_H, flip: !upper,
        label, lx: mid, ly: upper ? 7.4 : 39.6,
        leds: (isPlus(key) ? (upper ? [-1.8, 3.9] : [-4.3, 1.4]) : [upper ? -1.7 : 1.7]).map((dx, n) => ({
          x: mid + dx, y: (TOP + SFP_H + BOTTOM) / 2, shape: upper ? 'up' as const : 'down' as const, ...(n === 1 && { speed: cageSpeed(key) }),
        })),
      };
    }),
  };
}

const numbered = (prefix: string, first: number, count: number): [string, string][] =>
  range(count).map((i) => [`${prefix}${first + i}`, String(first + i)]);

/** The console over the management port, in one metal frame. */
function consoleStack(x: number, y: number, h: number, label: string): Part {
  const w = 16.6, jack = (h - 1.4) / 2 - 1.4;
  return {
    art: [{ kind: 'bay', x, y, w, h }],
    sockets: [
      { key: 'console', kind: 'rj45', x: x + 1.2, y: y + 0.9, w: w - 2.4, h: jack, label: 'CONSOLE', lx: x + w / 2, ly: y - 1.4 },
      { key: 'ether1', kind: 'rj45', x: x + 1.2, y: y + h - 0.9 - jack, w: w - 2.4, h: jack, flip: true, label, lx: x + w / 2, ly: y + h + 4 },
    ],
  };
}

/** One row of SFP cages with an ACT and a speed light over each: the second is lit at full speed only. */
function rowSfp(x: number, y: number, pitch: number, size: { w: number; h: number }, names: [string, string][], label: { y: number }, ledY: number, speedOf: (key: string) => string): SocketShape[] {
  return names.map(([key, text], i) => {
    const sx = x + i * pitch, mid = sx + size.w / 2;
    return {
      key, kind: 'sfp', x: sx, y, ...size, label: text, lx: mid, ly: label.y,
      leds: [{ x: mid - pitch * 0.31, y: ledY, shape: 'square' }, { x: mid + pitch * 0.31, y: ledY, shape: 'square', speed: speedOf(key) }],
    };
  });
}

function panel(width: number, name: FrontPanelShape['name'], ...parts: (Part | PanelArt)[]): FrontPanelShape {
  const out: FrontPanelShape = { width, height: U, sockets: [], art: [], name };
  for (const p of parts) {
    if ('sockets' in p) { out.sockets.push(...p.sockets); out.art.push(...p.art); } else out.art.push(p);
  }
  return out;
}

/** The CRS317's cooling slots over a block at `x`, in the pressed outline they share. `x0` is the first slot's foot. */
function vent(x: number, outline: string, x0: number, count: number, more: string[] = []): PanelArt[] {
  const slots = range(count).map((i) => `M${(x0 + i * 4.66).toFixed(2)} 13.3 l3 -10.2 h2.6 l-3 10.2 Z`);
  return [{ kind: 'recess', x, y: 0, d: outline }, { kind: 'cut', x, y: 0, d: [...slots, ...more].join(' ') }];
}
/** The short slots where an outline narrows to a strip. */
const shortSlots = (x0: number, count: number, y: number) => range(count).map((i) => `M${(x0 + i * 4.66).toFixed(2)} ${y + 2.3} l0.6 -2.3 h2.4 l-0.6 2.3 Z`);

/** The CRS310's slots: bars at 45° in a weave that repeats every 16.9 mm, with a square hole where one ends. */
const wovenSlots = (x: number, y: number): PanelArt[] => {
  const bar = (left: number, top: number, h: number, dx: number): PanelArt => ({ kind: 'slot', x: x + left, y: y + top, h, dx, w: 1.3 });
  const hole = (cx: number, cy: number) => bar(cx - 0.45, cy - 0.45, 0.9, 0.9);
  return [
    hole(1.7, 1.9), bar(2, 1.8, 4.6, 4.3),
    ...range(7).flatMap((n) => {
      const at = 16.9 * n;
      return [
        bar(at + 2.2, 1.8, 9, 8.6), bar(at + 6.4, 6.1, 4.7, 4.4), bar(at + 10.8, 8.3, 2.5, 2.3), hole(at + 15.2, 10.6),
        bar(at + 12.5, 3.9, 5, -4.9), bar(at + 14.7, 1.7, 4.9, -4.9), bar(at + 19.1, 1.7, 2.7, -2.6), hole(at + 23.6, 1.8),
      ].filter((b) => !('dx' in b) || b.x + Math.abs(b.dx) < x + 126.5);
    }),
    bar(120.5, 5.4, 5.4, 5.2), hole(125.7, 10.6),
  ];
};

const combo = (n: number, side: 'sfp' | 'copper'): [string, string] => [`combo${n}-${side}`, `${n}${side === 'sfp' ? 'F' : 'T'}`];

const PANELS: Record<string, FrontPanelShape> = {
  'CRS328-4C-20S-4S+': panel(443, { x: 437, y: 11.5, size: 5 },
    stackedSfp(18, numbered('sfp', 1, 8), 'SFP'),
    stackedSfp(87.5, numbered('sfp', 9, 8), 'SFP'),
    stackedSfp(158.5, [...numbered('sfp', 17, 4), ...[1, 2, 3, 4].map((n) => combo(n, 'sfp'))], 'SFP'),
    // The line around the combo ports starts between cages 20 and 2F.
    { kind: 'frame', x: 187.5, y: 2.6, w: 79, h: 39.4 },
    { kind: 'text', x: 224.5, y: 7.4, text: 'COMBO', size: 3 },
    {
      art: [{ kind: 'bay', x: 229, y: 8.9, w: 33.4, h: 26.4 }],
      sockets: [1, 2, 3, 4].map((n) => {
        const upper = n % 2 === 0, x = 230.2 + Math.floor((n - 1) / 2) * 16, [key, label] = combo(n, 'copper');
        return { key, kind: 'rj45', x, y: upper ? 9.8 : 22.8, w: 14.8, h: 11.6, flip: !upper, label, lx: x + 7.4, ly: upper ? 7.4 : 39.6 };
      }),
    },
    { kind: 'text', x: 264.9, y: U / 2, text: 'GIGABIT ETH', size: 2.2, vertical: true },
    stackedSfp(274.5, numbered('sfp-sfpplus', 1, 4), 'SFP+', true),
    {
      art: [{ kind: 'bay', x: 316, y: 22, w: 17, h: 13.3 }],
      sockets: [{ key: 'console', kind: 'rj45', x: 317.1, y: 22.9, w: 14.8, h: 11.6, label: 'CONSOLE', lx: 324.5, ly: 39.6 }],
    },
    { kind: 'button', x: 341, y: 30.5 }, { kind: 'text', x: 341, y: 39.6, text: 'RESET', size: 2.6 },
    { kind: 'button', x: 351, y: 30.5 }, { kind: 'text', x: 351, y: 39.6, text: 'MODE', size: 2.6 },
  ),
  'CRS326-24S+2Q+': panel(443, { x: 437, y: 11.5, size: 5 },
    stackedSfp(16.8, numbered('sfp-sfpplus', 1, 8), 'SFP+'),
    stackedSfp(80, numbered('sfp-sfpplus', 9, 8), 'SFP+'),
    stackedSfp(143.2, numbered('sfp-sfpplus', 17, 8), 'SFP+'),
    {
      art: [{ kind: 'bay', x: 207.4, y: TOP - 0.7, w: 20.4, h: BOTTOM + SFP_H - TOP + 1.4 }, { kind: 'text', x: 231, y: U / 2, text: 'QSFP+', size: 2.6, vertical: true }],
      sockets: [2, 1].map((n) => ({
        key: `qsfpplus${n}`, kind: 'qsfp', x: 208.2, y: n === 2 ? TOP : BOTTOM, w: 18.8, h: SFP_H, flip: n === 1,
        label: String(n), lx: 217.6, ly: n === 2 ? 7.4 : 39.6,
        leds: [{ x: n === 2 ? 212.6 : 222.6, y: (TOP + SFP_H + BOTTOM) / 2, shape: n === 2 ? 'up' : 'down' }],
      })),
    },
    consoleStack(236, TOP - 0.7, BOTTOM + SFP_H - TOP + 1.4, 'MGMT'),
    { kind: 'button', x: 259.5, y: 31 }, { kind: 'text', x: 260, y: 39.6, text: 'RESET', size: 2.6 },
    { kind: 'usb', x: 267, y: 20, w: 7, h: 15.3 },
  ),
  'CRS317-1G-16S+': panel(443, { x: 437, y: 11.5, size: 5 },
    // The first outline starts as a strip and the last one runs on as one, over the console.
    ...vent(8.5, 'M-3.2 14.6 V11.6 Q-3 10.2 -1.6 10.2 H13 C19 10.2 18 2 24 2 H57.3 L54 14.6 Z', 21, 7,
      [...shortSlots(-2, 4, 11), 'M16.4 13.3 L17.4 10.2 L20.2 7.6 L18.9 13.3 Z']),
    ...[72.5, 136.5].flatMap((x) => vent(x, 'M-0.3 14.6 L3.6 2 H58.4 L54.4 14.6 Z', 2.8, 11)),
    ...vent(200.5, 'M0 14.6 L4.1 2 H89.8 V4.6 Q89.6 6.3 88 6.3 H64 C58 6.3 58 14.6 53.2 14.6 Z', 3.3, 11,
      [...shortSlots(62.2, 6, 3.1), 'M56.2 9.4 L58.2 3.1 H60.8 L59.8 6.2 Z']),
    ...[8.5, 72.5, 136.5, 200.5].map((x, i): Part => ({
      art: [{ kind: 'bay', x, y: 24, w: 4 * SFP_PITCH + 0.3, h: 11.4 }],
      sockets: rowSfp(x + 0.7, 24.8, SFP_PITCH, { w: SFP_W, h: 9.8 }, numbered('sfp-sfpplus', 1 + i * 4, 4).map(([k, n]): [string, string] => [k, `SFP+ ${n}`]), { y: 40.4 }, 20.4, cageSpeed),
    })),
    consoleStack(263.5, 10.4, 25.2, 'ETH/BOOT'),
    { kind: 'button', x: 286, y: 31.5 }, { kind: 'text', x: 286, y: 37.6, text: 'RESET', size: 2.6 },
  ),
  'CRS310-1G-5S-4S+': panel(200, { x: 195.5, y: 14, size: 2.5 },
    ...wovenSlots(42.5, 3.5),
    consoleStack(23.6, 9.4, 27.4, 'ETH / PoE in'),
    {
      art: [{ kind: 'line', x: 43, y: 40.6, w: 82.6 }, { kind: 'text', x: 43, y: 43.2, text: 'SFP', size: 2.2, anchor: 'start' },
        { kind: 'line', x: 127.6, y: 40.6, w: 65.6, red: true }, { kind: 'text', x: 127.6, y: 43.2, text: 'SFP+', size: 2.2, anchor: 'start', red: true }],
      sockets: rowSfp(43, 26.6, 16.9, { w: 15, h: 10.8 }, [...numbered('sfp', 1, 5), ...numbered('sfp-sfpplus', 1, 4).map(([k, n]): [string, string] => [k, `${n}+`])], { y: 23.6 }, 22.4, cageSpeed)
        .map((s) => (isPlus(s.key) ? { ...s, red: true } : s)),
    },
    { kind: 'button', x: 14.5, y: 32.4 }, { kind: 'text', x: 14.5, y: 28.4, text: 'RESET', size: 2.2 },
  ),
};

const BY_MODEL = new Map(Object.entries(PANELS).map(([k, v]) => [k.toLowerCase(), v]));

/** The drawing for a model, by the name RouterOS reports, with or without its RM or IN ending. */
export function frontPanelFor(model: string | null | undefined): FrontPanelShape | undefined {
  const m = (model ?? '').trim().toLowerCase();
  return BY_MODEL.get(m) ?? BY_MODEL.get(m.replace(/-?(rm|in)$/, ''));
}

/** Pixels per millimeter that fit a panel in `avail` px: never too small to click, nor blown up. */
export function panelScale(avail: number, width: number, min = 1.7): number {
  return Math.min(3.4, Math.max(min, avail / width));
}

/** A port in a socket. */
export interface PlacedPort<P> {
  port: P;
  /** Which socket of a combo port this is. */
  side?: 'sfp' | 'copper';
  /** The combo socket that isn't the active one. */
  unused?: boolean;
}

interface PanelPort extends LaneState { name: string; default_name?: string | null; sfp_present?: boolean | null }

/**
 * Each socket's port, or a broken-out cage's lanes. Null when the device's
 * ports don't match the panel one for one: the usual faceplate then draws
 * them, so that no port is ever left out because of a drawing.
 */
export function placeOnPanel<P extends PanelPort>(
  shape: FrontPanelShape | undefined, ports: P[], cages: { key: string; lanes: P[]; singlePort?: P }[],
): Map<string, PlacedPort<P>[]> | null {
  if (!shape) return null;
  const byName = new Map(ports.map((p) => [portBasis(p), p]));
  const byCage = new Map(cages.map((c) => [c.key, c]));
  const placed = new Map<string, PlacedPort<P>[]>();
  const used = new Set<string>();
  for (const { key } of shape.sockets) {
    if (key === 'console') continue;
    const [name, side] = key.split(/-(?=(?:sfp|copper)$)/) as [string, PlacedPort<P>['side']];
    const port = byName.get(name), cage = byCage.get(name);
    used.add(name);
    if (cage) placed.set(key, cageTiles(cage).map((lane) => ({ port: lane })));
    // With a module in, a combo port's SFP socket takes over from the copper one.
    else if (port) placed.set(key, [side ? { port, side, unused: (side === 'sfp') !== !!port.sfp_present } : { port }]);
    else return null;
  }
  return [...byName.keys(), ...byCage.keys()].every((n) => used.has(n)) ? placed : null;
}
