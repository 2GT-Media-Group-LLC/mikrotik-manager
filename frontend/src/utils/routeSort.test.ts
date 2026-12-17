import { describe, it, expect } from 'vitest';
import { sortRoutes, nextSorts, readSorts, type RouteKeys } from './routeSort';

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

  it('sorts by a second column within the first (#638)', () => {
    const rows = [r('10.0.0.0/8', { table: 'vpn' }), r('2.0.0.0/8', { table: 'main' }), r('1.0.0.0/8', { table: 'vpn' }), r('3.0.0.0/8', { table: 'main', distance: '5' })];
    const byTableThenDistance = sortRoutes(rows, (x) => x, [{ key: 'table', dir: 'asc' }, { key: 'distance', dir: 'desc' }]);
    expect(byTableThenDistance.map((x) => x.dst)).toEqual(['3.0.0.0/8', '2.0.0.0/8', '1.0.0.0/8', '10.0.0.0/8']);
    const byTableThenDstDesc = sortRoutes(rows, (x) => x, [{ key: 'table', dir: 'asc' }, { key: 'dst', dir: 'desc' }]);
    expect(byTableThenDstDesc.map((x) => x.dst)).toEqual(['3.0.0.0/8', '2.0.0.0/8', '10.0.0.0/8', '1.0.0.0/8']);
  });
});

describe('nextSorts (#638)', () => {
  it('sorts by one column on a plain click, turning it round on the next', () => {
    expect(nextSorts([{ key: 'dst', dir: 'asc' }], 'table', false)).toEqual([{ key: 'table', dir: 'asc' }]);
    expect(nextSorts([{ key: 'table', dir: 'asc' }], 'table', false)).toEqual([{ key: 'table', dir: 'desc' }]);
    expect(nextSorts([{ key: 'table', dir: 'asc' }, { key: 'dst', dir: 'asc' }], 'table', false)).toEqual([{ key: 'table', dir: 'asc' }]);
  });

  it('adds a column with Shift, turns round one already there, and keeps three at most', () => {
    let s = nextSorts([{ key: 'table', dir: 'asc' }], 'dst', true);
    expect(s).toEqual([{ key: 'table', dir: 'asc' }, { key: 'dst', dir: 'asc' }]);
    s = nextSorts(s, 'dst', true);
    expect(s).toEqual([{ key: 'table', dir: 'asc' }, { key: 'dst', dir: 'desc' }]);
    s = nextSorts(nextSorts(s, 'gateway', true), 'comment', true);
    expect(s.map((x) => x.key)).toEqual(['dst', 'gateway', 'comment']);
  });
});

describe('readSorts', () => {
  it('reads a saved list, the single sort saved before, and nothing that is broken', () => {
    expect(readSorts({ key: 'table', dir: 'desc' })).toEqual([{ key: 'table', dir: 'desc' }]);
    expect(readSorts([{ key: 'table', dir: 'asc' }, { key: 'nope', dir: 'asc' }, { key: 'table', dir: 'desc' }])).toEqual([{ key: 'table', dir: 'asc' }]);
    expect(readSorts('x')).toBeNull();
    expect(readSorts(null)).toBeNull();
  });
});
