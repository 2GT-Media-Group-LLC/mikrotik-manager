import { gateTtlSeconds, firstPollDelayMs } from '../schedulerGate';

describe('gateTtlSeconds', () => {
  it('outlives the interval, so a daily task stays daily', () => {
    expect(gateTtlSeconds(86_400_000)).toBeGreaterThan(86_400);
    expect(gateTtlSeconds(3_600_000)).toBeGreaterThan(3_600);
  });

  it('keeps ten minutes of slack for short intervals', () => {
    expect(gateTtlSeconds(60_000)).toBe(660);
  });

  it('falls back to the slack alone for a bad interval', () => {
    expect(gateTtlSeconds(NaN)).toBe(600);
    expect(gateTtlSeconds(-5)).toBe(600);
  });
});

describe('firstPollDelayMs (D507)', () => {
  const ids = Array.from({ length: 50 }, (_, i) => i + 1);

  it('puts fast polls first, then logs, then the slow poll', () => {
    for (const id of ids) {
      const fast = firstPollDelayMs('fast', id, 30_000);
      const logs = firstPollDelayMs('logs', id, 60_000);
      const slow = firstPollDelayMs('slow', id, 300_000);
      expect(fast).toBeGreaterThanOrEqual(0);
      expect(fast).toBeLessThan(10_000);
      expect(logs).toBeGreaterThanOrEqual(15_000);
      expect(logs).toBeLessThan(30_000);
      expect(slow).toBeGreaterThanOrEqual(30_000);
      expect(slow).toBeLessThan(60_000);
    }
  });

  it('spreads devices out rather than starting them together', () => {
    const slow = new Set(ids.map((id) => Math.floor(firstPollDelayMs('slow', id, 300_000) / 1000)));
    expect(slow.size).toBeGreaterThan(20);
  });

  it('is the same for a device every time', () => {
    expect(firstPollDelayMs('slow', 7, 300_000)).toBe(firstPollDelayMs('slow', 7, 300_000));
  });

  it('never waits more than half the interval', () => {
    for (const id of ids) expect(firstPollDelayMs('slow', id, 40_000)).toBeLessThanOrEqual(20_000);
  });
});
