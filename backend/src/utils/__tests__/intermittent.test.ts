import { intermittentOverdue, offlineAction, recoveryAlert, describeDuration } from '../intermittent';

const now = new Date('2026-09-25T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
const base = { intermittent: true, alertAfterMin: 1440, wasOffline: true, offlineSince: hoursAgo(1), alreadyAlerted: false, now };

describe('offlineAction', () => {
  it('alerts once for a normal device going offline', () => {
    expect(offlineAction({ ...base, intermittent: false, wasOffline: false })).toBe('alert');
    expect(offlineAction({ ...base, intermittent: false, wasOffline: true })).toBe('none');
  });
  it('stays quiet when an intermittent device drops out', () => {
    expect(offlineAction({ ...base, wasOffline: false, offlineSince: now })).toBe('none');
    expect(offlineAction(base)).toBe('none');
  });
  it('alerts once when it has been gone longer than its limit', () => {
    expect(offlineAction({ ...base, offlineSince: hoursAgo(25) })).toBe('alert-long-offline');
    expect(offlineAction({ ...base, offlineSince: hoursAgo(25), alreadyAlerted: true })).toBe('none');
  });
  it('never alerts with a limit of 0', () => {
    expect(offlineAction({ ...base, alertAfterMin: 0, offlineSince: hoursAgo(500) })).toBe('none');
  });
});

describe('recoveryAlert', () => {
  it('only follows a long-offline alert for intermittent devices', () => {
    expect(recoveryAlert(true, false)).toBe(false);
    expect(recoveryAlert(true, true)).toBe(true);
    expect(recoveryAlert(false, false)).toBe(true);
  });
});

it('describes durations plainly', () => {
  expect(describeDuration(45)).toBe('45 minutes');
  expect(describeDuration(25 * 60)).toBe('25 hours');
  expect(describeDuration(72 * 60)).toBe('3 days');
});

describe('intermittentOverdue (#672)', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  it('is overdue only past its limit, and never with 0', () => {
    expect(intermittentOverdue(60, '2026-12-20T10:30:00Z', now)).toBe(true);
    expect(intermittentOverdue(60, '2026-12-20T11:30:00Z', now)).toBe(false);
    expect(intermittentOverdue(0, '2026-01-01T00:00:00Z', now)).toBe(false);
    expect(intermittentOverdue(null, '2026-12-19T13:00:00Z', now)).toBe(false); // the default is a day
    expect(intermittentOverdue(null, '2026-12-19T11:00:00Z', now)).toBe(true);
    expect(intermittentOverdue(60, null, now)).toBe(true);
  });
});
