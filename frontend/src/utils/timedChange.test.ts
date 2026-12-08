import { describe, it, expect } from 'vitest';
import { toLocalInput, defaultRevertAt, revertAtError, revertAtIso } from './timedChange';

describe('timed change time', () => {
  const now = new Date(2026, 11, 8, 15, 37, 12);
  it('suggests this time tomorrow on the hour', () => {
    expect(defaultRevertAt(now)).toBe('2026-12-09T15:00');
  });
  it('formats a local input', () => {
    expect(toLocalInput(new Date(2026, 0, 2, 3, 4))).toBe('2026-01-02T03:04');
  });
  it('refuses an empty, past, too-soon or too-far time', () => {
    expect(revertAtError('', now)).toMatch(/Pick when/);
    expect(revertAtError('2026-12-08T15:38', now)).toMatch(/2 minutes/);
    expect(revertAtError('2026-12-01T10:00', now)).toMatch(/2 minutes/);
    expect(revertAtError('2028-12-09T10:00', now)).toMatch(/366 days/);
    expect(revertAtError('2026-12-09T10:00', now)).toBeNull();
  });
  it('sends the instant', () => {
    expect(revertAtIso('2026-12-09T10:00')).toBe(new Date(2026, 11, 9, 10, 0).toISOString());
  });
});
