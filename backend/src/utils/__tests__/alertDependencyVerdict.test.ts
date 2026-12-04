import { dependencyVerdict, chainIn, behindIn, type UpstreamLink } from '../../services/alertDependencies';
import { recoveryKind, inStartupGrace, STARTUP_GRACE_SEC } from '../pollFailures';

jest.mock('../../config/database', () => ({ query: jest.fn() }));

const u = (name: string, status = 'online', failing = false, depth = 1): UpstreamLink => ({ id: depth, name, depth, status, failing });

describe('dependencyVerdict (D507)', () => {
  it('behind the nearest device that is down or missing polls', () => {
    expect(dependencyVerdict([u('sw'), u('core', 'offline', false, 2)])).toMatchObject({ kind: 'behind', via: { name: 'core' } });
    expect(dependencyVerdict([u('sw', 'online', true), u('core', 'offline', false, 2)])).toMatchObject({ kind: 'behind', via: { name: 'sw' } });
  });
  it('checks the nearest online device when all above look fine', () => {
    expect(dependencyVerdict([u('sw'), u('core', 'online', false, 2)])).toMatchObject({ kind: 'check', nearest: { name: 'sw' } });
  });
  it('alone with nothing managed above it', () => {
    expect(dependencyVerdict([])).toEqual({ kind: 'alone' });
    expect(dependencyVerdict([u('old', 'disabled')])).toEqual({ kind: 'alone' });
  });
});

describe('recovery and start-up grace', () => {
  it('a device that was behind or being checked announces no recovery of its own', () => {
    expect(recoveryKind('behind')).toBe('none');
    expect(recoveryKind('checking')).toBe('none');
    expect(recoveryKind('device')).toBe('device');
  });
  it('the grace lasts STARTUP_GRACE_SEC', () => {
    expect(inStartupGrace(0)).toBe(true);
    expect(inStartupGrace(STARTUP_GRACE_SEC - 1)).toBe(true);
    expect(inStartupGrace(STARTUP_GRACE_SEC)).toBe(false);
  });
});

describe('chainIn and behindIn', () => {
  // Two core switches that each see the other as their way up (the real top
  // is a firewall the manager doesn't manage), with a switch and an AP below.
  const graph = new Map([
    [1, { id: 1, name: '100G', status: 'online', upstream: 2, failing: false }],
    [2, { id: 2, name: 'BigSwitch', status: 'online', upstream: 1, failing: false }],
    [3, { id: 3, name: 'TOR', status: 'online', upstream: 2, failing: false }],
    [4, { id: 4, name: 'AP', status: 'online', upstream: 3, failing: false }],
    [5, { id: 5, name: 'gateway', status: 'online', upstream: null, failing: false }],
  ]);
  it('a loop of peers is nobody\'s parent, so neither keeps the other quiet', () => {
    expect(chainIn(graph, 1)).toEqual([]);
    expect(chainIn(graph, 2)).toEqual([]);
  });
  it('below a loop, the chain goes up into it and stops', () => {
    expect(chainIn(graph, 4).map((u) => u.name)).toEqual(['TOR', 'BigSwitch', '100G']);
    expect(chainIn(graph, 5)).toEqual([]);
  });
  it('counts what is behind, not peers', () => {
    expect(behindIn(graph, 2)).toBe(2);
    expect(behindIn(graph, 1)).toBe(0);
    expect(behindIn(graph, 3)).toBe(1);
    expect(behindIn(graph, 4)).toBe(0);
  });
});
