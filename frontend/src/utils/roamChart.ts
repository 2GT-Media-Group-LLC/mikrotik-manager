/** Geometry of the roaming chart: one lane per access point, time across. */
import type { JourneyItem, RoamJourney, RoamMove } from '../services/api';

export interface View { from: number; to: number }

export const viewOf = (j: Pick<RoamJourney, 'from' | 'to'>): View => ({ from: Date.parse(j.from), to: Date.parse(j.to) });

/** Every move, those inside bursts too, in time order. */
export const allMoves = (items: JourneyItem[]): RoamMove[] =>
  items.flatMap((i) => (i.type === 'burst' ? i.moves : i.type === 'move' ? [i] : []));

const STEPS_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7200];

/** Round local times for the axis, at most `max` of them. */
export function ticks(v: View, max: number): number[] {
  const step = (STEPS_MIN.find((m) => (v.to - v.from) / (m * 60_000) <= Math.max(1, max)) ?? 10_080) * 60_000;
  // On the clock where the reader is: 6 AM there, not 6 AM UTC.
  const shift = new Date(v.from).getTimezoneOffset() * 60_000;
  const out: number[] = [];
  for (let t = Math.ceil((v.from - shift) / step) * step + shift; t <= v.to; t += step) out.push(t);
  return out;
}

export interface Marker { x: number; moves: RoamMove[] }

/**
 * Moves on a lane as markers that don't cover each other: the lane is cut in
 * slots `slot` pixels wide, and what lands in one is one marker in its middle.
 * A move alone in its slot is where it happened.
 */
export function markers(moves: { x: number; move: RoamMove }[], slot: number): Marker[] {
  const slots = new Map<number, Marker>();
  for (const { x, move } of moves) {
    const n = Math.floor(x / slot);
    const m = slots.get(n);
    if (m) { m.moves.push(move); m.x = (n + 0.5) * slot; }
    else slots.set(n, { x, moves: [move] });
  }
  return [...slots.values()];
}

const WORSE = { smooth: 0, late: 1, weak: 1, dropped: 2 } as const;
export type Tone = 'good' | 'warn' | 'bad';
/** The color of a marker: that of its roughest move. */
export const toneOf = (moves: RoamMove[]): Tone =>
  (['good', 'warn', 'bad'] as const)[Math.max(...moves.map((m) => (m.kind === 'rejoin' && m.outcome !== 'dropped' ? 0 : WORSE[m.outcome])))]!;

/** The stretches between stays when no access point had the client. */
export function offline(stays: RoamJourney['stays'], v: View): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let end = stays[0] ? Date.parse(stays[0].from) : v.from;
  for (const s of stays) {
    const from = Date.parse(s.from);
    if (from > end) out.push({ from: end, to: from });
    end = Math.max(end, s.to ? Date.parse(s.to) : v.to);
  }
  if (stays.length && end < v.to) out.push({ from: end, to: v.to });
  return out;
}
