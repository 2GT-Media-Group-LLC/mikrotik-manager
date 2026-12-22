import { describe, expect, it } from 'vitest';
import { sessionSearchChoices, sessionSearchLimit } from './sessionSearchLimit';

describe('Session Search Limit (#684)', () => {
  it('shows 25 seconds for a value the server would not use', () => {
    expect([undefined, 0, 9, 121, 30.5, '60'].map(sessionSearchLimit)).toEqual([25, 25, 25, 25, 25, 25]);
    expect(sessionSearchLimit(90)).toBe(90);
  });
  it('keeps a number set through the API in the list', () => {
    expect(sessionSearchChoices(25)).toEqual([25, 45, 60, 90, 120]);
    expect(sessionSearchChoices(30)).toEqual([25, 30, 45, 60, 90, 120]);
  });
});
