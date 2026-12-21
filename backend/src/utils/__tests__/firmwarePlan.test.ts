import { upgradeDecision, rosMajor, verifyUpgrade, scheduleDecision } from '../firmwarePlan';

describe('upgradeDecision', () => {
  it('skips a new major version unless allowed', () => {
    const d = upgradeDecision('6.49.13', '7.20.4');
    expect(d).toMatchObject({ action: 'skip', code: 'major' });
    expect(d.action === 'skip' && d.reason).toContain('RouterOS 6 to 7');
    expect(upgradeDecision('6.49.13', '7.20.4', { allowMajor: true })).toEqual({ action: 'upgrade' });
    // Within a major version nothing changes, and a beta of the next one is still a major jump.
    expect(upgradeDecision('6.48.6', '6.49.13')).toEqual({ action: 'upgrade' });
    expect(upgradeDecision('7.24.3', '8.0beta1')).toMatchObject({ action: 'skip', code: 'major' });
  });

  it('reads the major version', () => {
    expect(rosMajor('6.49.13 (long-term)')).toBe(6);
    expect(rosMajor('7.25')).toBe(7);
    expect(rosMajor('')).toBeNull();
    expect(rosMajor(null)).toBeNull();
  });

  it('upgrades only to a genuinely newer version', () => {
    expect(upgradeDecision('7.24.3', '7.24.4')).toEqual({ action: 'upgrade' });
    expect(upgradeDecision('7.25beta3', '7.25')).toEqual({ action: 'upgrade' });
  });

  it('never downgrades, e.g. a stable device pointed at the long-term channel', () => {
    const d = upgradeDecision('7.24.4', '7.20.8');
    expect(d.action).toBe('skip');
    expect(d.action === 'skip' && d.reason).toMatch(/older than the installed 7\.24\.4/);
  });

  it('skips when current, and when versions cannot be compared', () => {
    expect(upgradeDecision('7.24.4', '7.24.4')).toEqual({ action: 'skip', reason: 'Already up to date' });
    expect(upgradeDecision('7.24.4', '')).toMatchObject({ action: 'skip' });
    expect(upgradeDecision('', '7.24.4')).toMatchObject({ action: 'skip' });
  });
});

describe('verifyUpgrade', () => {
  it('passes only when the device reports the target version', () => {
    expect(verifyUpgrade('7.24.4', '7.24.4', '7.24.3')).toEqual({ ok: true });
  });

  it('fails when the version did not move, moved elsewhere, or cannot be read', () => {
    expect(verifyUpgrade('7.24.4', '7.24.3', '7.24.3')).toMatchObject({ ok: false, error: expect.stringMatching(/still reports 7\.24\.3/) });
    expect(verifyUpgrade('7.24.4', '7.25', '7.24.3')).toMatchObject({ ok: false, error: expect.stringMatching(/Expected 7\.24\.4/) });
    expect(verifyUpgrade('7.24.4', '', '7.24.3')).toMatchObject({ ok: false, error: expect.stringMatching(/could not be read/) });
  });
});

describe('scheduleDecision', () => {
  const at = new Date('2026-09-28T02:00:00Z');
  it('waits before its time and starts inside its window', () => {
    expect(scheduleDecision(at, null, new Date('2026-09-28T01:59:00Z'))).toBe('wait');
    expect(scheduleDecision(at, null, new Date('2026-09-28T02:30:00Z'))).toBe('start');
  });

  it('is missed, not caught up, once the window has passed', () => {
    expect(scheduleDecision(at, null, new Date('2026-09-28T03:01:00Z'))).toBe('missed');   // default 60 min
    const until = new Date('2026-09-28T05:00:00Z');
    expect(scheduleDecision(at, until, new Date('2026-09-28T04:00:00Z'))).toBe('start');
    expect(scheduleDecision(at, until, new Date('2026-09-28T09:00:00Z'))).toBe('missed');
  });
});
