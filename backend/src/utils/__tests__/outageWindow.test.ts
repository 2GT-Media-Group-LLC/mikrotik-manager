import {
  countedLengthSeconds, isFullyPlanned, outageCountsSql, outageLengthSeconds, outageSecondsInWindow, outageSecondsSql, plannedSecondsInWindow,
} from '../outageWindow';

// Outside review P2-25.
describe('outageSecondsInWindow', () => {
  const now = new Date('2026-10-01T00:00:00Z');
  const windowStart = new Date('2026-09-01T00:00:00Z'); // 30 days
  const at = (iso: string) => new Date(iso);

  it('counts an outage inside the window in full', () => {
    expect(outageSecondsInWindow({ went_offline_at: at('2026-09-10T00:00:00Z'), came_back_online_at: at('2026-09-10T01:00:00Z') }, windowStart, now)).toBe(3600);
  });

  it('counts the part of an outage that began before the window', () => {
    // Down from Aug 31 18:00 to Sep 1 06:00: only the 6 hours inside count. It used to count as nothing.
    expect(outageSecondsInWindow({ went_offline_at: at('2026-08-31T18:00:00Z'), came_back_online_at: at('2026-09-01T06:00:00Z') }, windowStart, now)).toBe(6 * 3600);
  });

  it('counts an outage still in progress up to now', () => {
    expect(outageSecondsInWindow({ went_offline_at: at('2026-09-28T00:00:00Z'), came_back_online_at: null }, windowStart, now)).toBe(3 * 86400);
  });

  it('counts the whole window for a device down since before it', () => {
    expect(outageSecondsInWindow({ went_offline_at: at('2026-08-01T00:00:00Z'), came_back_online_at: null }, windowStart, now)).toBe(30 * 86400);
  });

  it('ignores an outage that ended before the window', () => {
    expect(outageSecondsInWindow({ went_offline_at: at('2026-08-01T00:00:00Z'), came_back_online_at: at('2026-08-02T00:00:00Z') }, windowStart, now)).toBe(0);
  });

  it('reports an ongoing outage\'s length so far', () => {
    expect(outageLengthSeconds({ went_offline_at: at('2026-09-30T23:00:00Z'), came_back_online_at: null }, now)).toBe(3600);
  });
});

// #674: planned downtime doesn't count against availability.
describe('planned outages', () => {
  const now = new Date('2026-10-01T00:00:00Z');
  const windowStart = new Date('2026-09-01T00:00:00Z');
  const at = (iso: string) => new Date(iso);
  const planned = { went_offline_at: at('2026-09-10T02:00:00Z'), came_back_online_at: at('2026-09-10T02:20:00Z'), planned_until: at('2026-09-10T02:20:00Z') };
  const overran = { went_offline_at: at('2026-09-10T02:00:00Z'), came_back_online_at: at('2026-09-10T03:00:00Z'), planned_until: at('2026-09-10T02:10:00Z') };

  it('counts none of an outage planned from start to end', () => {
    expect(outageSecondsInWindow(planned, windowStart, now)).toBe(0);
    expect(plannedSecondsInWindow(planned, windowStart, now)).toBe(1200);
    expect(isFullyPlanned(planned, now)).toBe(true);
    expect(countedLengthSeconds(planned, now)).toBe(0);
  });

  it('counts what is left once the planned period is over', () => {
    expect(outageSecondsInWindow(overran, windowStart, now)).toBe(50 * 60);
    expect(plannedSecondsInWindow(overran, windowStart, now)).toBe(10 * 60);
    expect(isFullyPlanned(overran, now)).toBe(false);
    expect(countedLengthSeconds(overran, now)).toBe(50 * 60);
    expect(outageLengthSeconds(overran, now)).toBe(60 * 60);
  });

  it('treats an outage still going, inside its planned period, as planned so far', () => {
    const ongoing = { went_offline_at: at('2026-09-30T23:50:00Z'), came_back_online_at: null, planned_until: at('2026-10-01T01:00:00Z') };
    expect(outageSecondsInWindow(ongoing, windowStart, now)).toBe(0);
    expect(plannedSecondsInWindow(ongoing, windowStart, now)).toBe(600);
    expect(isFullyPlanned(ongoing, now)).toBe(true);
  });

  it('counts an unplanned outage in full, as before', () => {
    const plain = { went_offline_at: at('2026-09-10T00:00:00Z'), came_back_online_at: at('2026-09-10T01:00:00Z'), planned_until: null };
    expect(outageSecondsInWindow(plain, windowStart, now)).toBe(3600);
    expect(plannedSecondsInWindow(plain, windowStart, now)).toBe(0);
    expect(isFullyPlanned(plain, now)).toBe(false);
  });

  it('gives the 97% fleet of the issue its 100% back', () => {
    // A switch down 20 minutes for its Sunday update, every week of a 30-day month.
    const sundays = ['2026-09-06', '2026-09-13', '2026-09-20', '2026-09-27'].map((d) => ({
      went_offline_at: at(`${d}T02:00:00Z`), came_back_online_at: at(`${d}T02:20:00Z`), planned_until: at(`${d}T02:20:00Z`),
    }));
    const counted = sundays.reduce((s, o) => s + outageSecondsInWindow(o, windowStart, now), 0);
    const before = sundays.reduce((s, o) => s + outageSecondsInWindow({ ...o, planned_until: null }, windowStart, now), 0);
    expect(before).toBe(80 * 60);
    expect(counted).toBe(0);
  });

  it('leaves planned time out of the SQL too', () => {
    expect(outageSecondsSql(`INTERVAL '30 days'`, 'a')).toContain('GREATEST(a.went_offline_at, a.planned_until, NOW() - INTERVAL \'30 days\')');
    expect(outageSecondsSql(`INTERVAL '30 days'`)).toMatch(/^GREATEST\(0, /);
    expect(outageCountsSql('a')).toBe('(a.planned_until IS NULL OR a.planned_until < COALESCE(a.came_back_online_at, NOW()))');
  });
});
