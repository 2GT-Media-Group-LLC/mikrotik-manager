import { describe, it, expect } from 'vitest';
import { DEFAULT_ENROL_MINUTES, enrolMinutesError, savedEnrolMinutes } from './remoteSiteEnrol';

const REASON = 'Enter 0 (never expire) or a whole number of minutes from 5 to 1440.';

describe('enrolMinutesError', () => {
  it('takes 0 and whole minutes from 5 to 1440', () => {
    for (const v of ['0', '5', '30', '1440', ' 60 ']) expect(enrolMinutesError(v)).toBeNull();
  });
  it('refuses anything else with a reason, as the server does', () => {
    for (const v of ['', ' ', '1', '4', '1441', '-5', '2.5', 'abc', '1e3', '030']) expect([v, enrolMinutesError(v)]).toEqual([v, REASON]);
  });
});

describe('savedEnrolMinutes', () => {
  it('reads the saved setting, 30 when it is missing or not one the server would keep', () => {
    expect(DEFAULT_ENROL_MINUTES).toBe(30);
    expect(savedEnrolMinutes(0)).toBe(0);
    expect(savedEnrolMinutes(90)).toBe(90);
    for (const v of [undefined, null, 3, '60', 2000]) expect(savedEnrolMinutes(v)).toBe(30);
  });
});
