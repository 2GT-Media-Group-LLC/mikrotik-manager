/**
 * Which of an access point's signal readings of a client can be believed.
 *
 * RouterOS reports nonsense for some clients at times: -78, then 129, then
 * -14, minutes on end, and it's in its own log too. The impossible values are
 * easy to tell, but the ones around them are no better: -31 among them is as
 * made up as 129. So a reading near an impossible one is left out as well,
 * and the rest are kept: the same client in the next room reads a true -37.
 */

/** Stronger than this isn't a real reading, however near the client is (-20 beside the AP is). */
export const STRONGEST_SIGNAL = -10;
export const isImpossibleSignal = (dbm: number): boolean => dbm > STRONGEST_SIGNAL;

/**
 * Readings this near an impossible one, from the same AP, are left out. At 5
 * minutes a few made-up strong ones still got through in a week of a real
 * client's; longer than 10 only cost good ones.
 */
export const DOUBT_MS = 10 * 60_000;

export interface Reading { at: number; deviceId: number; dbm: number }
export interface Readings {
  kept: Reading[];
  /** The ones not to be believed. */
  dropped: Reading[];
}

/** `readings` in time order. */
export function trustedReadings(readings: Reading[]): Readings {
  const bad = new Map<number, number[]>();
  for (const r of readings) {
    if (!isImpossibleSignal(r.dbm)) continue;
    const l = bad.get(r.deviceId);
    if (l) l.push(r.at); else bad.set(r.deviceId, [r.at]);
  }
  const kept: Reading[] = [];
  const dropped: Reading[] = [];
  const next = new Map<number, number>(); // each device's list is walked once
  for (const r of readings) {
    const times = bad.get(r.deviceId);
    let i = next.get(r.deviceId) ?? 0;
    while (times && i < times.length && times[i]! < r.at - DOUBT_MS) i++;
    next.set(r.deviceId, i);
    (times && i < times.length && times[i]! <= r.at + DOUBT_MS ? dropped : kept).push(r);
  }
  return { kept, dropped };
}

export interface SignalPoint { time: string; signal_strength: number | null }

/**
 * A client's signal over time, one point per `windowMs`: only the AP it was
 * on counts. One it left lists it for about five minutes more, with the last
 * reading it had (`on` says which AP it was on at a time, or null when the
 * log doesn't). A window with nothing but readings that can't be believed has
 * a point without a signal.
 */
export function signalOverTime(
  { kept, dropped }: Readings, on: (at: number) => number | null, windowMs: number, until: number,
): SignalPoint[] {
  const windows = new Map<number, { sum: number; n: number }>();
  const add = (r: Reading, count: boolean) => {
    const here = on(r.at);
    if (here !== null && here !== r.deviceId) return;
    const w = Math.floor(r.at / windowMs);
    const v = windows.get(w) ?? { sum: 0, n: 0 };
    if (count) { v.sum += r.dbm; v.n++; }
    windows.set(w, v);
  };
  for (const r of kept) add(r, true);
  for (const r of dropped) add(r, false);
  return [...windows].sort((a, b) => a[0] - b[0]).map(([w, v]) => ({
    time: new Date(Math.min((w + 1) * windowMs, until)).toISOString(),
    signal_strength: v.n ? Math.round(v.sum / v.n) : null,
  }));
}
