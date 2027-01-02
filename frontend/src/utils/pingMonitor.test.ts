import { describe, expect, it } from 'vitest';
import type { MonitorInfo, MonitorPeriod } from '../services/api';
import { formatLatency, formatUptime, intervalChoices, monitorChanged, monitorForm, monitorFormError, offlineAfter, reasonText, shortStatus, stripSegments } from './pingMonitor';

describe('the words (#708)', () => {
  it('says what it is behind, when that may be named', () => {
    expect(reasonText('behind', { name: 'core-switch' })).toBe('core-switch, which it’s behind, is down.');
    expect(reasonText('behind', null)).toBe('Something it’s behind is down.');
    expect(reasonText(null)).toBeNull();
  });
  it('rounds latency and uptime without making them better than they are', () => {
    expect(formatLatency(0.3)).toBe('< 1 ms');
    expect(formatLatency(3.21)).toBe('3.2 ms');
    expect(formatLatency(123.4)).toBe('123 ms');
    expect(formatLatency(null)).toBeNull();
    expect(formatUptime(100)).toBe('100%');
    expect(formatUptime(99.999)).toBe('99.99%');
    expect(formatUptime(0)).toBe('0%');
    expect(formatUptime(null)).toBe('—');
  });
  it('shows latency on a map card only while it answers', () => {
    expect(shortStatus({ state: 'online', latency_ms: 3 })).toBe('Online · 3.0 ms');
    expect(shortStatus({ state: 'offline', latency_ms: null })).toBe('Offline');
    // All a topology viewer gets.
    expect(shortStatus({ state: 'online' })).toBe('Online');
  });
});

describe('the form', () => {
  it('starts off, with the defaults', () => {
    expect(monitorForm(null)).toEqual({ enabled: false, intervalSec: 60, failThreshold: '3' });
  });
  it('refuses what the server would', () => {
    const f = (failThreshold: string) => monitorFormError({ enabled: true, intervalSec: 60, failThreshold });
    for (const ok of ['1', '3', '10']) expect(f(ok)).toBeNull();
    for (const bad of ['', '0', '11', '2.5', 'x', '-1']) expect(f(bad)).toBeTruthy();
    expect(monitorFormError({ enabled: false, intervalSec: 60, failThreshold: '' })).toBeNull();
  });
  it('knows a change from none', () => {
    const was = { enabled: true, interval_sec: 60, fail_threshold: 3 } as MonitorInfo;
    expect(monitorChanged(monitorForm(was), was)).toBe(false);
    expect(monitorChanged({ ...monitorForm(was), intervalSec: 300 }, was)).toBe(true);
    expect(monitorChanged({ ...monitorForm(null), failThreshold: '5' }, null)).toBe(false);
  });
  it('keeps an interval set over the API among the choices', () => {
    expect(intervalChoices(45).map((i) => i.sec)).toEqual([30, 45, 60, 120, 300, 600, 1800, 3600]);
    expect(offlineAfter({ enabled: true, intervalSec: 60, failThreshold: '3' })).toBe('3 min');
    expect(offlineAfter({ enabled: true, intervalSec: 30, failThreshold: '3' })).toBe('90 seconds');
  });
});

it('lays the periods out over the range, gaps included', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 5, 1, h)).toISOString();
  const p = (state: MonitorPeriod['state'], from: number, to: number | null): MonitorPeriod => ({ state, reason: null, started_at: at(from), ended_at: to === null ? null : at(to) });
  // Newest first, as the server sends them; the oldest began before the range.
  const s = stripSegments([p('online', 18, null), p('offline', 12, 18), p('online', -5, 6)], Date.parse(at(0)), Date.parse(at(24)));
  expect(s.map((x) => [x.state, x.pct])).toEqual([['online', 25], [null, 25], ['offline', 25], ['online', 25]]);
});
