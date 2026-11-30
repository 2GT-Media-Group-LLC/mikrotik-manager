import { describe, it, expect } from 'vitest';
import { DEFAULT_LOG_FILTERS, customWindow, isDefaultLogFilters, readLogFilters, toLocalInput } from './firewallLogFilters';

const RANGES = ['1h', '24h', '7d', '30d'];

describe('Firewall Logs filters (#489)', () => {
  it('reads back what was stored', () => {
    const f = { ...DEFAULT_LOG_FILTERS, action: 'drop', deviceId: '4', range: '7d', search: '10.0.0.5' };
    expect(readLogFilters(JSON.stringify(f), RANGES)).toEqual(f);
  });

  it('falls back to the defaults for nothing, junk or odd values', () => {
    expect(readLogFilters(null, RANGES)).toEqual(DEFAULT_LOG_FILTERS);
    expect(readLogFilters('{not json', RANGES)).toEqual(DEFAULT_LOG_FILTERS);
    expect(readLogFilters('[1,2]', RANGES)).toEqual(DEFAULT_LOG_FILTERS);
    const odd = readLogFilters(JSON.stringify({ deviceId: 'x', range: '__proto__', action: 5, from: 'tomorrow' }), RANGES);
    expect(odd).toMatchObject({ deviceId: '', range: '24h', action: '', from: '' });
  });

  it('keeps a custom window', () => {
    const f = readLogFilters(JSON.stringify({ range: 'custom', from: '2026-11-01T08:00', to: '2026-11-01T09:30' }), RANGES);
    expect(f).toMatchObject({ range: 'custom', from: '2026-11-01T08:00', to: '2026-11-01T09:30' });
  });

  it('knows when there is nothing to reset', () => {
    expect(isDefaultLogFilters(DEFAULT_LOG_FILTERS)).toBe(true);
    // A custom window left behind on a fixed period doesn't count.
    expect(isDefaultLogFilters({ ...DEFAULT_LOG_FILTERS, from: '2026-11-01T08:00' })).toBe(true);
    expect(isDefaultLogFilters({ ...DEFAULT_LOG_FILTERS, protocol: 'udp' })).toBe(false);
    expect(isDefaultLogFilters({ ...DEFAULT_LOG_FILTERS, range: 'custom', from: '2026-11-01T08:00' })).toBe(false);
  });

  it('turns a custom window into since and until', () => {
    const w = customWindow('2026-11-01T08:00', '2026-11-01T09:30');
    expect(w).toEqual({ since: new Date('2026-11-01T08:00').toISOString(), until: new Date('2026-11-01T09:30').toISOString() });
    expect(customWindow('2026-11-01T08:00', '')).toEqual({ since: new Date('2026-11-01T08:00').toISOString() });
  });

  it('says what is wrong with a window it cannot ask for', () => {
    expect(customWindow('', '')).toEqual({ error: 'Pick a start date and time.' });
    expect(customWindow('2026-11-01T09:30', '2026-11-01T08:00')).toEqual({ error: 'The end must be after the start.' });
    expect(customWindow('2026-11-01T09:30', '2026-11-01T09:30')).toEqual({ error: 'The end must be after the start.' });
  });

  it('formats a date for a datetime-local input', () => {
    expect(toLocalInput(new Date(2026, 10, 1, 8, 5))).toBe('2026-11-01T08:05');
  });
});
