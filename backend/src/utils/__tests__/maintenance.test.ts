import { coveringOccurrence, parseWeeklyCron, parseWindowInput, weeklyCron, windowCovers, windowScope, type MaintenanceWindowRow } from '../maintenance';

const w = (over: Partial<MaintenanceWindowRow>): MaintenanceWindowRow => ({
  site_id: null, device_ids: [], start_at: '2026-09-01T02:00:00Z', end_at: '2026-09-01T04:00:00Z',
  recurring_cron: null, active: true, ...over,
});
const at = (iso: string) => new Date(iso);

describe('windowCovers', () => {
  it('covers every device when no devices are listed (what the UI saved)', () => {
    expect(windowCovers(w({}), { id: 8, site_id: null }, at('2026-09-01T03:00:00Z'))).toBe(true);
    expect(windowCovers(w({}), { id: 1, site_id: null }, at('2026-09-01T03:00:00Z'))).toBe(true);
  });

  it('covers only the listed devices when there are some', () => {
    expect(windowCovers(w({ device_ids: [8] }), { id: 8, site_id: null }, at('2026-09-01T03:00:00Z'))).toBe(true);
    expect(windowCovers(w({ device_ids: [8] }), { id: 1, site_id: null }, at('2026-09-01T03:00:00Z'))).toBe(false);
  });

  it('respects the one-off span and the active flag', () => {
    expect(windowCovers(w({}), { id: 8, site_id: null }, at('2026-09-01T04:30:00Z'))).toBe(false);
    expect(windowCovers(w({ active: false }), { id: 8, site_id: null }, at('2026-09-01T03:00:00Z'))).toBe(false);
  });

  it('repeats a weekly window on later weeks, for its duration', () => {
    // Sundays 02:00-04:00 UTC; first occurrence Sunday 6 September.
    const weekly = w({ start_at: '2026-09-06T02:00:00Z', end_at: '2026-09-06T04:00:00Z', recurring_cron: '0 2 * * 0' });
    expect(windowCovers(weekly, { id: 8, site_id: null }, at('2026-09-27T03:15:00Z'))).toBe(true);   // three Sundays later
    expect(windowCovers(weekly, { id: 8, site_id: null }, at('2026-09-27T04:30:00Z'))).toBe(false);  // after that occurrence
    expect(windowCovers(weekly, { id: 8, site_id: null }, at('2026-09-28T03:00:00Z'))).toBe(false);  // a Monday
    expect(windowCovers(weekly, { id: 8, site_id: null }, at('2026-08-30T03:00:00Z'))).toBe(false);  // before the first
  });

  it('evaluates the repeat in the manager time zone', () => {
    // Daily 02:00 in New York is 06:00 UTC (EDT).
    const daily = w({ start_at: '2026-09-01T06:00:00Z', end_at: '2026-09-01T07:00:00Z', recurring_cron: '0 2 * * *' });
    expect(windowCovers(daily, { id: 8, site_id: null }, at('2026-09-20T06:30:00Z'), 'America/New_York')).toBe(true);
    expect(windowCovers(daily, { id: 8, site_id: null }, at('2026-09-20T02:30:00Z'), 'America/New_York')).toBe(false);
  });

  it('covers every device of one site for a quick maintenance (D589)', () => {
    const quick = w({ start_at: '2026-09-01T00:00:00Z', end_at: '2026-09-01T02:00:00Z', site_id: 3 });
    expect(windowCovers(quick, { id: 8, site_id: 3 }, at('2026-09-01T01:00:00Z'))).toBe(true);
    expect(windowCovers(quick, { id: 8, site_id: 4 }, at('2026-09-01T01:00:00Z'))).toBe(false);
    expect(windowCovers(quick, { id: 8, site_id: null }, at('2026-09-01T01:00:00Z'))).toBe(false);
    expect(windowCovers(quick, { id: 8, site_id: 3 }, at('2026-09-01T03:00:00Z'))).toBe(false);
  });
});

describe('coveringOccurrence (#674)', () => {
  it('gives the end of a one-off window', () => {
    expect(coveringOccurrence(w({}), { id: 8, site_id: null }, at('2026-09-01T03:00:00Z'))).toEqual({
      start: at('2026-09-01T02:00:00Z'), end: at('2026-09-01T04:00:00Z'),
    });
    expect(coveringOccurrence(w({}), { id: 8, site_id: null }, at('2026-09-01T05:00:00Z'))).toBeNull();
  });

  it('gives the end of the occurrence of a weekly window that is on now', () => {
    // Tuesdays and Thursdays 01:00 UTC for 90 minutes, from Tuesday 1 September.
    const weekly = w({ start_at: '2026-09-01T01:00:00Z', end_at: '2026-09-01T02:30:00Z', recurring_cron: weeklyCron([2, 4], 1, 0) });
    expect(coveringOccurrence(weekly, { id: 8, site_id: null }, at('2026-09-10T02:00:00Z'))).toEqual({
      start: at('2026-09-10T01:00:00Z'), end: at('2026-09-10T02:30:00Z'),
    });
    expect(coveringOccurrence(weekly, { id: 8, site_id: null }, at('2026-09-09T02:00:00Z'))).toBeNull(); // a Wednesday
    expect(coveringOccurrence(weekly, { id: 8, site_id: null }, at('2026-09-10T02:31:00Z'))).toBeNull();
  });

  it('runs a weekly window across midnight into the next day', () => {
    // Saturdays 23:00 for three hours: on at Sunday 01:00, off by Sunday 02:01.
    const late = w({ start_at: '2026-09-05T23:00:00Z', end_at: '2026-09-06T02:00:00Z', recurring_cron: weeklyCron([6], 23, 0) });
    expect(windowCovers(late, { id: 8, site_id: null }, at('2026-09-13T01:00:00Z'))).toBe(true);
    expect(coveringOccurrence(late, { id: 8, site_id: null }, at('2026-09-13T01:00:00Z'))?.end).toEqual(at('2026-09-13T02:00:00Z'));
    expect(windowCovers(late, { id: 8, site_id: null }, at('2026-09-13T02:01:00Z'))).toBe(false);
    // Sunday 23:30 isn't in it: the window starts on Saturdays only.
    expect(windowCovers(late, { id: 8, site_id: null }, at('2026-09-13T23:30:00Z'))).toBe(false);
  });

  it('follows the manager time zone through a daylight saving change', () => {
    // Sundays 03:00 Berlin time for an hour: 01:00 UTC in summer, 02:00 UTC in winter.
    const berlin = w({ start_at: '2026-09-06T01:00:00Z', end_at: '2026-09-06T02:00:00Z', recurring_cron: weeklyCron([0], 3, 0) });
    expect(windowCovers(berlin, { id: 8, site_id: null }, at('2026-09-13T01:30:00Z'), 'Europe/Berlin')).toBe(true);
    expect(windowCovers(berlin, { id: 8, site_id: null }, at('2026-11-01T01:30:00Z'), 'Europe/Berlin')).toBe(false);
    expect(windowCovers(berlin, { id: 8, site_id: null }, at('2026-11-01T02:30:00Z'), 'Europe/Berlin')).toBe(true);
  });
});

describe('weekly crons (#674)', () => {
  it('writes and reads back the days and time', () => {
    expect(weeklyCron([5, 1, 3], 2, 30)).toBe('30 2 * * 1,3,5');
    expect(weeklyCron([0, 1, 2, 3, 4, 5, 6], 4, 0)).toBe('0 4 * * *');
    expect(parseWeeklyCron('30 2 * * 1,3,5')).toEqual({ days: [1, 3, 5], hour: 2, minute: 30 });
    expect(parseWeeklyCron('0 4 * * *')).toEqual({ days: [0, 1, 2, 3, 4, 5, 6], hour: 4, minute: 0 });
    expect(parseWeeklyCron('0 4 * * 7')).toEqual({ days: [0], hour: 4, minute: 0 });
  });

  it('leaves other crons to be shown as they are', () => {
    expect(parseWeeklyCron('*/15 * * * *')).toBeNull();
    expect(parseWeeklyCron('0 4 1 * *')).toBeNull();
    expect(parseWeeklyCron('0 25 * * 1')).toBeNull();
    expect(parseWeeklyCron(null)).toBeNull();
  });

  it('names the scope', () => {
    expect(windowScope({ site_id: 3, device_ids: [] })).toBe('site');
    expect(windowScope({ site_id: null, device_ids: [4] })).toBe('devices');
    expect(windowScope({ site_id: null, device_ids: [] })).toBe('all');
  });
});

describe('parseWindowInput (#674)', () => {
  const now = at('2026-09-01T12:00:00Z');
  const ok = (r: ReturnType<typeof parseWindowInput>) => {
    if ('error' in r) throw new Error(r.error);
    return r;
  };

  it('reads a one-off window for chosen devices', () => {
    const r = ok(parseWindowInput({ name: ' Core swap ', note: 'Ticket 12', scope: 'devices', device_ids: [4, '5', 4],
      start_at: '2026-09-02T01:00:00Z', end_at: '2026-09-02T03:00:00Z' }, {}, now));
    expect(r).toEqual({ name: 'Core swap', note: 'Ticket 12', site_id: null, device_ids: [4, 5],
      start_at: at('2026-09-02T01:00:00Z'), end_at: at('2026-09-02T03:00:00Z'), recurring_cron: null });
  });

  it('reads a weekly window for a site', () => {
    const r = ok(parseWindowInput({ name: 'Sunday updates', scope: 'site', site_id: 3,
      weekly: { days: [0], time: '02:00', duration_min: 90 } }, {}, now));
    expect(r).toMatchObject({ site_id: 3, device_ids: [], recurring_cron: '0 2 * * 0', start_at: now });
    expect(r.end_at.getTime() - r.start_at.getTime()).toBe(90 * 60_000);
  });

  it('keeps the old meaning without a scope: no devices is every device', () => {
    const r = ok(parseWindowInput({ name: 'All', device_ids: [], start_at: '2026-09-02T01:00:00Z', end_at: '2026-09-02T02:00:00Z' }, {}, now));
    expect(r).toMatchObject({ site_id: null, device_ids: [] });
  });

  it('refuses what the form refuses too', () => {
    const base = { name: 'w', start_at: '2026-09-02T01:00:00Z', end_at: '2026-09-02T02:00:00Z' };
    expect(parseWindowInput({ ...base, name: '  ' })).toEqual({ error: 'Give the window a name.' });
    expect(parseWindowInput({ ...base, end_at: base.start_at })).toEqual({ error: 'The window must end after it starts.' });
    expect(parseWindowInput({ ...base, scope: 'devices', device_ids: [] }))
      .toEqual({ error: 'Choose at least one device, or cover a site or every device.' });
    expect(parseWindowInput({ ...base, scope: 'site' })).toEqual({ error: 'Choose the site the window covers.' });
    expect(parseWindowInput({ ...base, device_ids: ['x'] })).toEqual({ error: 'device_ids must be a list of device ids.' });
    const weekly = (over: Record<string, unknown>) => parseWindowInput({ name: 'w', weekly: { days: [1], time: '02:00', duration_min: 60, ...over } });
    expect(weekly({ duration_min: 0 })).toEqual({ error: 'The window must last at least a minute.' });
    expect(weekly({ duration_min: 7 * 24 * 60 + 1 })).toEqual({ error: 'A weekly window can last at most a week.' });
    expect(weekly({ days: [] })).toEqual({ error: 'Choose at least one day of the week.' });
    expect(weekly({ days: [7] })).toEqual({ error: 'Choose at least one day of the week.' });
    expect(weekly({ time: '24:00' })).toEqual({ error: 'Give the start time as HH:MM.' });
    expect(parseWindowInput({ ...base, recurring_cron: '0 2 * *' })).toEqual({ error: expect.stringContaining('five fields') });
  });

  it('changes only what an edit gives', () => {
    const stored = { name: 'Old', note: 'n', site_id: 3, device_ids: [], start_at: at('2026-09-02T01:00:00Z'),
      end_at: at('2026-09-02T02:00:00Z'), recurring_cron: '0 1 * * 3' };
    expect(ok(parseWindowInput({ name: 'New' }, stored, now))).toEqual({ ...stored, name: 'New' });
    // A repeat can be taken off, which the old COALESCE update couldn't do.
    expect(ok(parseWindowInput({ recurring_cron: null }, stored, now)).recurring_cron).toBeNull();
    expect(ok(parseWindowInput({ scope: 'devices', device_ids: [9] }, stored, now))).toMatchObject({ site_id: null, device_ids: [9] });
  });
});
