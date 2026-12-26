import { describe, it, expect } from 'vitest';
import { barLabel, barMinutes, clientBars, clientTrend, countTicks, rangeMinutes, timeTicks } from './clientBars';

const MIN = 60_000;

describe('Connected Clients bars', () => {
  it('picks the narrowest slot that keeps the bars readable', () => {
    expect(barMinutes(rangeMinutes('1h'))).toBe(5);
    expect(barMinutes(rangeMinutes('6h'))).toBe(10);
    expect(barMinutes(rangeMinutes('24h'))).toBe(30);
    expect(barMinutes(rangeMinutes('7d'))).toBe(180);
  });

  it('shows each slot\'s peak and low, so nothing between bars is lost', () => {
    const start = 1_000 * 30 * MIN; // on a 30-minute boundary
    const points = [140, 154, 122, 150, 148, 147].map((value, i) => ({ ts: start + i * 5 * MIN, value }));
    points.push({ ts: start + 30 * MIN, value: 149 });
    expect(clientBars(points, 30)).toEqual([
      { ts: start, value: 154, low: 122 },
      { ts: start + 30 * MIN, value: 149, low: 149 },
    ]);
  });

  it('keeps five-minute points as they are on the shortest range', () => {
    const points = [1, 2, 3].map((value, i) => ({ ts: i * 5 * MIN, value }));
    expect(clientBars(points, 5).map((b) => b.value)).toEqual([1, 2, 3]);
  });

  it('labels the slot width', () => {
    expect(barLabel(5)).toBe('5-min');
    expect(barLabel(30)).toBe('30-min');
    expect(barLabel(180)).toBe('3-hour');
    expect(barLabel(1440)).toBe('1-day');
  });
});

describe('Connected Clients line', () => {
  const DAY = 1440 * MIN;
  const start = 1_000 * 30 * MIN;

  it('sets each slot beside the one 24 hours earlier', () => {
    const now = [{ ts: start, value: 10 }, { ts: start + 5 * MIN, value: 14 }];
    const earlier = [{ ts: start - DAY, value: 8 }, { ts: start - 3 * DAY, value: 99 }];
    expect(clientTrend(now, earlier, 30)).toEqual([{ ts: start, value: 14, low: 10, before: 8 }]);
  });

  it('breaks where polling stopped, not between slow polls', () => {
    const at = (min: number) => ({ ts: start + min * MIN, value: 5 });
    expect(clientTrend([at(0), at(15), at(30)], [], 5).map((p) => p.value)).toEqual([5, 5, 5]);
    expect(clientTrend([at(0), at(60)], [], 5).map((p) => p.value)).toEqual([5, null, 5]);
  });

  it('puts ticks on round local times', () => {
    const from = new Date(2026, 5, 10, 15, 32).getTime();
    const hours = timeTicks(from, from + DAY, '24h').map((t) => new Date(t).getHours());
    expect(hours).toEqual([16, 20, 0, 4, 8, 12]);
  });

  it('counts clients in whole, round steps', () => {
    expect(countTicks(265)).toEqual([0, 100, 200, 300]);
    expect(countTicks(3)).toEqual([0, 1, 2, 3, 4]);
    expect(countTicks(0)).toEqual([0]);
  });
});
