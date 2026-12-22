import { signalOverTime, trustedReadings, type Reading } from '../signalReadings';

const T0 = Date.UTC(2026, 11, 1, 12);
const MIN = 60_000;
const r = (min: number, dbm: number, deviceId = 1): Reading => ({ at: T0 + min * MIN, deviceId, dbm });
const every = (from: number, to: number, dbm: number, deviceId = 1) => Array.from({ length: to - from }, (_, i) => r(from + i, dbm, deviceId));
const inOrder = (...l: Reading[][]) => l.flat().sort((a, b) => a.at - b.at);

describe('which readings can be believed', () => {
  it('drops an impossible one and those within 10 minutes of it, on that AP only', () => {
    const { kept, dropped } = trustedReadings(inOrder(every(0, 30, -78), [r(14.5, 129)], every(0, 30, -50, 2)));
    expect(dropped.filter((d) => d.dbm !== 129).map((d) => (d.at - T0) / MIN)).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
    expect(kept.filter((k) => k.deviceId === 2)).toHaveLength(30);
    expect(dropped.some((d) => d.deviceId === 2)).toBe(false);
  });
  it('keeps a strong but possible signal', () => {
    expect(trustedReadings([r(0, -20), r(1, -10), r(2, -37)]).kept).toHaveLength(3);
    expect(trustedReadings([r(0, -9)]).kept).toHaveLength(0);
    expect(trustedReadings([])).toEqual({ kept: [], dropped: [] });
  });
});

describe('a client’s signal over time', () => {
  it('ignores the last reading of an AP it left, which lists it for minutes more', () => {
    // On AP 1 at -38, then to AP 2 at -50; AP 1 keeps saying -68 for five minutes.
    const all = trustedReadings(inOrder(every(0, 10, -38), every(10, 15, -68), every(10, 20, -50, 2)));
    const on = (at: number) => (at < T0 + 10 * MIN ? 1 : 2);
    expect(signalOverTime(all, on, 5 * MIN, T0 + 20 * MIN).map((p) => p.signal_strength)).toEqual([-38, -38, -50, -50]);
    // Where the log doesn't say, every AP's reading counts, as before.
    expect(signalOverTime(all, () => null, 5 * MIN, T0 + 20 * MIN)[2]!.signal_strength).toBe(-59);
  });
  it('has a gap where nothing could be believed, and none where there was nothing', () => {
    const all = trustedReadings(inOrder(every(0, 5, -45), every(20, 25, -31).map((x, i) => (i === 2 ? { ...x, dbm: 140 } : x))));
    const points = signalOverTime(all, () => 1, 5 * MIN, T0 + 23 * MIN);
    expect(points).toEqual([
      { time: new Date(T0 + 5 * MIN).toISOString(), signal_strength: -45 },
      { time: new Date(T0 + 23 * MIN).toISOString(), signal_strength: null }]);
  });
});
