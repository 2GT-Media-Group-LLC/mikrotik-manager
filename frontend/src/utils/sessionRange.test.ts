import { describe, expect, it } from 'vitest';
import { customWindow } from './sessionRange';

describe('custom session range (#666)', () => {
  it('turns local start and end into ISO times', () => {
    const w = customWindow('2026-12-19T08:00', '2026-12-19T09:30');
    expect(w).toEqual({ since: new Date('2026-12-19T08:00').toISOString(), until: new Date('2026-12-19T09:30').toISOString() });
  });

  it('runs until now without an end', () => {
    expect(customWindow('2026-12-19T08:00', '')).toEqual({ since: new Date('2026-12-19T08:00').toISOString(), until: null });
  });

  it('needs a start, and an end after it', () => {
    expect(customWindow('', '2026-12-19T09:30')).toBeNull();
    expect(customWindow('2026-12-19T09:30', '2026-12-19T09:30')).toBeNull();
    expect(customWindow('2026-12-19T09:30', '2026-12-19T08:00')).toBeNull();
    expect(customWindow('nonsense', '')).toBeNull();
  });
});
