import fc from 'fast-check';
import { cronMatches, lastMatch } from '../cron';
import { windowCovers } from '../maintenance';

const bruteForce = (cron: string, from: Date, floor: number, tz: string) => {
  for (let at = Math.floor(from.getTime() / 60_000) * 60_000; at >= floor; at -= 60_000) if (cronMatches(cron, new Date(at), tz)) return at;
  return null;
};

describe('lastMatch', () => {
  // Zones with daylight saving, a half-hour offset, and one that moves by half an hour.
  it('finds what looking at every minute finds', () => {
    const field = (max: number) => fc.oneof(fc.constant('*'), fc.integer({ min: 0, max }).map(String), fc.integer({ min: 2, max: 9 }).map((n) => `*/${n}`));
    fc.assert(fc.property(
      fc.tuple(field(59), field(23), fc.oneof(fc.constant('*'), fc.integer({ min: 1, max: 31 }).map(String)), fc.constant('*'), field(6)).map((f) => f.join(' ')),
      fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) }), fc.integer({ min: 0, max: 2 * 1440 }),
      fc.constantFrom('UTC', 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'not/a-zone'),
      (cron, from, back, tz) => {
        const floor = from - back * 60_000;
        expect(lastMatch(cron, new Date(from), floor, tz)?.getTime() ?? null).toBe(bruteForce(cron, new Date(from), floor, tz));
      }), { numRuns: 60 });
  });

  it('is quick for a week-long window that never comes round', () => {
    const w = { device_ids: [], start_at: '2020-01-01T00:00:00Z', end_at: '2020-01-08T00:00:00Z', recurring_cron: '0 0 31 2 *', site_id: null, active: true };
    const t = Date.now();
    for (let i = 0; i < 50; i++) expect(windowCovers(w, { id: 1, site_id: null }, new Date('2026-06-01T12:34:00Z'), 'Europe/Amsterdam')).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
