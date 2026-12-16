import { describe, it, expect } from 'vitest';
import { sortRoutes, type RouteKeys } from './routeSort';

const r = (dst: string, more: Partial<RouteKeys> = {}): RouteKeys =>
  ({ dst, gateway: '', interface: '', table: 'main', distance: '1', active: true, comment: '', ...more });

describe('sortRoutes (#638)', () => {
  it('sorts destinations as addresses, not text', () => {
    const rows = [r('10.10.0.0/16'), r('0.0.0.0/0'), r('10.2.0.0/16'), r('192.168.88.0/24')];
    expect(sortRoutes(rows, (x) => x, { key: 'dst', dir: 'asc' }).map((x) => x.dst))
      .toEqual(['0.0.0.0/0', '10.2.0.0/16', '10.10.0.0/16', '192.168.88.0/24']);
  });

  it('sorts IPv6 prefixes by their groups', () => {
    const rows = [r('2001:db8:10::/48'), r('::/0'), r('2001:db8:2::/48')];
    expect(sortRoutes(rows, (x) => x, { key: 'dst', dir: 'asc' }).map((x) => x.dst)).toEqual(['::/0', '2001:db8:2::/48', '2001:db8:10::/48']);
  });

  it('sorts distance as a number, descending too, ties by destination', () => {
    const rows = [r('10.0.0.0/8', { distance: '10' }), r('1.0.0.0/8', { distance: '2' }), r('2.0.0.0/8', { distance: '10' })];
    expect(sortRoutes(rows, (x) => x, { key: 'distance', dir: 'desc' }).map((x) => x.dst)).toEqual(['10.0.0.0/8', '2.0.0.0/8', '1.0.0.0/8']);
  });

  it('puts active routes first by status, and empty values last', () => {
    const rows = [r('1.0.0.0/8', { active: false, gateway: '' }), r('2.0.0.0/8', { gateway: 'ether1' })];
    expect(sortRoutes(rows, (x) => x, { key: 'status', dir: 'asc' })[0].dst).toBe('2.0.0.0/8');
    expect(sortRoutes(rows, (x) => x, { key: 'gateway', dir: 'asc' })[0].dst).toBe('2.0.0.0/8');
  });
});
