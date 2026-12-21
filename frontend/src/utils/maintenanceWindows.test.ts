import { describe, expect, it } from 'vitest';
import {
  describeDays, describeRepeat, emptyWindowForm, formatSpan, outageCounting, outagePlannedNote, parseWeeklyCron,
  weeklyCronFor, windowFormErrors, windowFormFrom, windowPayload, type WindowForm,
} from './maintenanceWindows';

// #674: maintenance windows and planned downtime.
const clock = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
const form = (over: Partial<WindowForm>): WindowForm => ({ ...emptyWindowForm(), name: 'Sunday updates', ...over });

describe('weekly repeats in words', () => {
  it('reads the crons the form writes', () => {
    expect(parseWeeklyCron('30 2 * * 1,3,5')).toEqual({ days: [1, 3, 5], hour: 2, minute: 30 });
    expect(parseWeeklyCron('*/5 * * * *')).toBeNull();
  });

  it('writes the cron the server would', () => {
    expect(weeklyCronFor([5, 1], '02:30')).toBe('30 2 * * 1,5');
    expect(weeklyCronFor([0, 1, 2, 3, 4, 5, 6], '00:00')).toBe('0 0 * * *');
    expect(weeklyCronFor([], '02:30')).toBeNull();
    expect(weeklyCronFor([1], '2:3')).toBeNull();
  });

  it('names the days', () => {
    expect(describeDays([0])).toBe('Sunday');
    expect(describeDays([4, 1])).toBe('Monday and Thursday');
    expect(describeDays([1, 3, 5])).toBe('Mon, Wed and Fri');
    expect(describeDays([1, 2, 3, 4, 5])).toBe('Weekdays');
    expect(describeDays([0, 6])).toBe('Weekends');
    expect(describeDays([0, 1, 2, 3, 4, 5, 6])).toBe('Every day');
  });

  it('says when it repeats, in the manager time zone', () => {
    expect(describeRepeat('0 2 * * 0', 'Europe/Berlin', clock)).toBe('Every Sunday at 02:00 (Europe/Berlin)');
    expect(describeRepeat('30 23 * * 1,3,5', 'UTC', clock)).toBe('Mon, Wed and Fri at 23:30 (UTC)');
    expect(describeRepeat('0 4 1 * *', 'UTC', clock)).toBe('Repeats (0 4 1 * *)');
  });

  it('formats spans', () => {
    expect(formatSpan(45 * 60)).toBe('45 min');
    expect(formatSpan(90 * 60)).toBe('1 h 30 min');
    expect(formatSpan(2 * 3600)).toBe('2 h');
    expect(formatSpan(3 * 86400)).toBe('3 days');
    expect(formatSpan(20)).toBe('20 s');
  });
});

describe('the window form', () => {
  it('refuses what the server refuses', () => {
    expect(windowFormErrors(form({ name: ' ' })).name).toBe('Give the window a name.');
    expect(windowFormErrors(form({ scope: 'devices', deviceIds: [] })).scope).toBe('Choose at least one device, or cover a site or every device.');
    expect(windowFormErrors(form({ scope: 'site', siteId: null })).scope).toBe('Choose the site the window covers.');
    expect(windowFormErrors(form({ scope: 'all', start: '2026-09-06T02:00', end: '2026-09-06T02:00' })).end).toBe('The window must end after it starts.');
    const weekly = (over: Partial<WindowForm>) => windowFormErrors(form({ scope: 'all', timing: 'weekly', ...over }));
    expect(weekly({ hours: '0', minutes: '0' }).duration).toBe('The window must last at least a minute.');
    expect(weekly({ hours: '169', minutes: '0' }).duration).toBe('A weekly window can last at most a week.');
    expect(weekly({ days: [] }).days).toBe('Choose at least one day of the week.');
    expect(weekly({ time: '25:00' }).time).toBe('Give the start time as HH:MM.');
    expect(weekly({})).toEqual({});
  });

  it('builds a weekly window for a site', () => {
    const body = windowPayload(form({ scope: 'site', siteId: 3, timing: 'weekly', days: [6, 0], time: '23:30', hours: '2', minutes: '15', note: ' Ticket 12 ' }));
    expect(body).toEqual({
      name: 'Sunday updates', note: 'Ticket 12', scope: 'site', site_id: 3, device_ids: [],
      weekly: { days: [0, 6], time: '23:30', duration_min: 135, starts_on: null },
    });
  });

  it('builds a one-off window for chosen devices', () => {
    const body = windowPayload(form({ scope: 'devices', deviceIds: [4, 5], start: '2026-09-06T02:00', end: '2026-09-06T03:00' }));
    expect(body).toMatchObject({ scope: 'devices', site_id: null, device_ids: [4, 5], recurring_cron: null });
    expect(new Date(body.end_at as string).getTime() - new Date(body.start_at as string).getTime()).toBe(3_600_000);
  });

  it('loads a stored window back into the form', () => {
    const f = windowFormFrom({
      name: 'w', note: null, site_id: 3, device_ids: [], recurring_cron: '30 23 * * 0,6',
      start_at: '2026-09-05T23:30:00Z', end_at: '2026-09-06T01:45:00Z',
    });
    expect(f).toMatchObject({ scope: 'site', siteId: 3, timing: 'weekly', days: [0, 6], time: '23:30', hours: '2', minutes: '15' });
    expect(windowFormFrom({ name: 'w', device_ids: [1], recurring_cron: '*/30 * * * *', start_at: '2026-09-05T23:30:00Z', end_at: '2026-09-06T00:00:00Z' }).timing).toBe('custom');
    // A custom cron is left as it is: the edit sends no timing.
    expect(windowPayload({ ...emptyWindowForm(), name: 'w', scope: 'devices', deviceIds: [1], timing: 'custom' })).not.toHaveProperty('weekly');
  });
});

describe('planned outages in the history', () => {
  const now = new Date('2026-09-10T00:00:00Z');
  it('says a planned outage did not count, and why', () => {
    const o = { went_offline_at: '2026-09-06T02:00:00Z', came_back_online_at: '2026-09-06T02:20:00Z', planned_until: '2026-09-06T02:20:00Z', planned_reason: 'the maintenance window "Sunday updates"' };
    expect(outageCounting(o, now)).toEqual({ kind: 'planned', plannedSec: 1200, countedSec: 0 });
    expect(outagePlannedNote(o, now)).toBe('Planned during the maintenance window "Sunday updates": not counted against availability.');
  });

  it('says how much of an overrun counted', () => {
    const o = { went_offline_at: '2026-09-06T02:00:00Z', came_back_online_at: '2026-09-06T03:00:00Z', planned_until: '2026-09-06T02:10:00Z', planned_reason: 'a firmware upgrade' };
    expect(outageCounting(o, now)).toEqual({ kind: 'partly', plannedSec: 600, countedSec: 3000 });
    expect(outagePlannedNote(o, now)).toBe('Planned during a firmware upgrade for the first 10 min; the 50 min after that counted.');
  });

  it('says nothing about an ordinary outage', () => {
    expect(outagePlannedNote({ went_offline_at: '2026-09-06T02:00:00Z', came_back_online_at: null, planned_until: null }, now)).toBeNull();
  });
});
