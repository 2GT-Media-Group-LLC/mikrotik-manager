import { stableLine, shouldAsk, reportChanged, nextDue, isDue, buildPayload, DAY_MS, JITTER_MS } from '../telemetry';

describe('stableLine', () => {
  it('is the major.minor of a stable release', () => {
    expect(stableLine('1.2.0')).toBe('1.2');
    expect(stableLine('1.2.7')).toBe('1.2');
    expect(stableLine('2.0.0')).toBe('2.0');
  });

  it('is null for betas and release candidates', () => {
    expect(stableLine('1.2.0-beta.10')).toBeNull();
    expect(stableLine('1.3.0-rc.1')).toBeNull();
    expect(stableLine('nonsense')).toBeNull();
  });
});

describe('shouldAsk', () => {
  it('asks once per stable line, never on betas or fixes after answering', () => {
    expect(shouldAsk(false, {}, '1.2.0')).toBe(true);
    expect(shouldAsk(false, { asked_line: '1.2' }, '1.2.0')).toBe(false);
    expect(shouldAsk(false, { asked_line: '1.2' }, '1.2.3')).toBe(false);
    expect(shouldAsk(false, { asked_line: '1.2' }, '1.3.0-beta.4')).toBe(false);
    expect(shouldAsk(false, { asked_line: '1.2' }, '1.3.0')).toBe(true);
  });

  it('never asks betas', () => {
    expect(shouldAsk(false, {}, '1.2.0-beta.10')).toBe(false);
  });

  it('never asks once it is on, while what is sent stays the same', () => {
    expect(shouldAsk(true, {}, '1.3.0')).toBe(false);
    expect(shouldAsk(true, { asked_line: '1.2', answered_schema: 1 }, '1.3.0', 1)).toBe(false);
  });

  it('closing it without answering asks again at the next update, stable or fix', () => {
    const later = { later_version: '1.2.0' };
    expect(shouldAsk(false, later, '1.2.0')).toBe(false);
    expect(shouldAsk(false, later, '1.2.1')).toBe(true);
    // An explicit No thanks holds for the line.
    expect(shouldAsk(false, { asked_line: '1.2', answered_schema: 1 }, '1.2.1')).toBe(false);
  });

  it('a change to what is sent asks everyone again, yes or no', () => {
    const yes = { asked_line: '1.2', answered_schema: 1 };
    expect(shouldAsk(true, yes, '1.2.3', 2)).toBe(true);
    expect(shouldAsk(false, yes, '1.2.3', 2)).toBe(true);
    // Answered before the schema was noted: that was schema 1.
    expect(reportChanged({ asked_line: '1.2' }, 2)).toBe(true);
    // Turned on from Settings on a beta (no line): still told.
    expect(shouldAsk(true, { answered_schema: 1 }, '1.3.0-beta.2', 2)).toBe(true);
    // Never answered: nothing changed for them.
    expect(reportChanged({}, 2)).toBe(false);
    // Closed without answering: not until the next update, sharing or not.
    expect(shouldAsk(true, { ...yes, later_version: '1.2.3' }, '1.2.3', 2)).toBe(false);
    expect(shouldAsk(true, { ...yes, later_version: '1.2.3' }, '1.2.4', 2)).toBe(true);
  });
});

describe('when reports are due', () => {
  it('a day later, plus up to an hour', () => {
    expect(nextDue(0, 0)).toBe(DAY_MS);
    expect(nextDue(0, 0.999)).toBeLessThan(DAY_MS + JITTER_MS);
  });

  it('due with no record, or once the time has passed', () => {
    expect(isDue({}, 0)).toBe(true);
    expect(isDue({ next_due_at: '2026-12-05T00:00:00Z' }, Date.parse('2026-12-04T23:00:00Z'))).toBe(false);
    expect(isDue({ next_due_at: '2026-12-05T00:00:00Z' }, Date.parse('2026-12-05T00:00:01Z'))).toBe(true);
    expect(isDue({ next_due_at: 'garbage' }, 0)).toBe(true);
  });
});

describe('buildPayload', () => {
  it('carries exactly the six fields, counts as whole numbers', () => {
    const p = buildPayload('id', '1.2.0', { devices: '42', sites: 3, clients: -1 });
    expect(p).toEqual({ schema: 1, install_id: 'id', version: '1.2.0', devices: 42, sites: 3, clients: 0 });
    expect(Object.keys(p).sort()).toEqual(['clients', 'devices', 'install_id', 'schema', 'sites', 'version']);
  });
});
