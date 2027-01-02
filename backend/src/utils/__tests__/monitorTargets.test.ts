import { addressInReach } from '../monitorAccess';
import { parseMonitorInput } from '../monitorTargets';
import { combineProbes, pickVantage, type NetDevice } from '../monitorVantage';

jest.mock('../../config/database', () => ({ query: jest.fn() }));

describe('settings from a request', () => {
  it('has defaults, and keeps what a target has', () => {
    expect(parseMonitorInput({ enabled: true })).toEqual({ checkType: 'icmp', enabled: true, intervalSec: 60, failThreshold: 3 });
    expect(parseMonitorInput({ enabled: false }, { interval_sec: 300, fail_threshold: 5 })).toMatchObject({ enabled: false, intervalSec: 300, failThreshold: 5 });
  });
  it.each([
    [{}], [{ enabled: 'yes' }], [{ enabled: true, interval_sec: 29 }], [{ enabled: true, interval_sec: 3601 }], [{ enabled: true, interval_sec: 60.5 }],
    [{ enabled: true, interval_sec: '60' }], [{ enabled: true, fail_threshold: 0 }], [{ enabled: true, fail_threshold: 11 }], [{ enabled: true, check_type: 'tcp' }], [null],
  ])('refuses %j', (body) => { expect(parseMonitorInput(body)).toHaveProperty('error'); });
});

describe('what a site-scoped account may have pinged', () => {
  const nets = ['192.168.10.1/24'];
  it('its own networks and the internet', () => {
    expect(addressInReach('192.168.10.77', nets)).toBe(true);
    expect(addressInReach('8.8.8.8', nets)).toBe(true);
    expect(addressInReach(null, nets)).toBe(true);
  });
  it('no other private address, and no name', () => {
    for (const a of ['192.168.11.5', '10.0.0.1', '127.0.0.1', '169.254.169.254', 'fd00::1', 'nas.example.com', 'redis', 'not an address']) expect(addressInReach(a, nets)).toBe(false);
  });
});

describe('where to ping from', () => {
  const dev = (id: number, siteId: number, nets: string[], more: Partial<NetDevice> = {}): NetDevice =>
    ({ id, siteId, type: 'router', online: true, sshOnly: false, jumped: false, networks: nets, ...more });
  it('MikroMan, with the router on that network as second opinion', () => {
    expect(pickVantage('192.0.2.5', 1, false, [dev(2, 1, ['192.0.2.2/24'], { type: 'switch' }), dev(3, 1, ['192.0.2.1/24'])])).toEqual({ self: true, routerId: 3, gatewayId: 3 });
    expect(pickVantage('203.0.113.5', 1, false, [dev(3, 1, ['192.0.2.1/24'])])).toEqual({ self: true, routerId: null, gatewayId: null });
  });
  it('the site\'s router behind a jump host, which ping can\'t go through', () => {
    expect(pickVantage('192.0.2.5', 1, false, [dev(3, 1, ['192.0.2.1/24'], { jumped: true })])).toEqual({ self: false, routerId: 3, gatewayId: 3 });
    expect(pickVantage('198.51.100.5', 1, true, [dev(3, 1, ['192.0.2.1/24'], { jumped: true })])).toEqual({ self: false, routerId: 3, gatewayId: null });
  });
  it('the site\'s router where another site has the same network', () => {
    const list = [dev(3, 1, ['192.0.2.1/24']), dev(4, 2, ['192.0.2.1/24'])];
    expect(pickVantage('192.0.2.5', 1, false, list)).toMatchObject({ self: false, routerId: 3 });
    expect(pickVantage('192.0.2.5', 2, false, list)).toMatchObject({ self: false, routerId: 4 });
  });
  it('not one that is offline or has no API, though the target is still behind it', () => {
    expect(pickVantage('192.0.2.5', 1, false, [dev(3, 1, ['192.0.2.1/24'], { online: false })])).toEqual({ self: true, routerId: null, gatewayId: 3 });
    expect(pickVantage('192.0.2.5', 1, false, [dev(3, 1, ['192.0.2.1/24'], { sshOnly: true })]).routerId).toBeNull();
  });
});

describe('two answers', () => {
  const ok = { result: 'ok' as const, latencyMs: 2 };
  const fail = { result: 'fail' as const };
  const cannot = { result: 'unknown' as const, reason: 'no_permission' as const };
  it('any answer wins', () => {
    expect(combineProbes(ok, undefined, null, null)).toEqual({ result: 'ok', latencyMs: 2, via: 'self', viaDeviceId: null });
    expect(combineProbes(fail, ok, 3, null)).toEqual({ result: 'ok', latencyMs: 2, via: 'router', viaDeviceId: 3 });
  });
  it('silence counts from where the target is heard', () => {
    expect(combineProbes(fail, undefined, null, 'self')).toEqual(fail);
    expect(combineProbes(fail, fail, 3, 'router')).toEqual(fail);
    expect(combineProbes(fail, cannot, 3, null)).toEqual(fail);
    // Only the router ever heard it, and the router can't say.
    expect(combineProbes(fail, cannot, 3, 'router')).toEqual(cannot);
    expect(combineProbes(undefined, cannot, 3, null)).toEqual(cannot);
  });
  it('nothing asked is no result', () => { expect(combineProbes(undefined, undefined, 3, null)).toBeNull(); });
});
