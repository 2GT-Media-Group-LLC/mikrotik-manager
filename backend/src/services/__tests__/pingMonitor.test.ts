/** The scheduler's limits, and how a target's surroundings are judged (#708). No database, no network. */
jest.mock('../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn(), transaction: jest.fn() }));
jest.mock('../platformBackup/service', () => ({ isRestoring: () => false }));
jest.mock('../pingRunner', () => ({ pingAddress: jest.fn(), pingFromRouter: jest.fn() }));
jest.mock('../monitorAlerts', () => ({ alertUnreachable: jest.fn(), alertRecovered: jest.fn() }));
jest.mock('../../routes/maintenanceWindows', () => ({ isSiteInMaintenance: jest.fn() }));

import { NEW_STATE } from '../../utils/monitorState';
import type { PingResult } from '../../utils/pingOutput';
import { PING_CONCURRENCY, ROUND_MAX, ROUTER_CONCURRENCY, pickDue, probeAll, resolveNodeAddress, type Ask } from '../PingMonitor';
import { judgeWays, reach } from '../monitorVerdict';

const ask = (id: number, over: Partial<Ask['vantage']> = {}, state: Partial<Ask['state']> = {}): Ask =>
  ({ id, address: `192.0.2.${id % 250}`, vantage: { self: true, routerId: null, gatewayId: null, ...over }, state: { ...NEW_STATE, ...state } });
const wait = () => new Promise((r) => setTimeout(r, 1));

describe('limits', () => {
  it('takes the targets that are due, longest waiting first, and no more than a round holds', () => {
    const targets = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, intervalSec: 60 }));
    const last = new Map(targets.map((t) => [t.id, 1_000_000 - t.id * 1000]));
    const due = pickDue(targets, last, new Map(), 1_060_000);
    expect(due).toHaveLength(ROUND_MAX);
    expect(due[0].id).toBe(200);
    expect(pickDue(targets, last, new Map(), 850_000)).toEqual([]);
  });

  it('a new target is due at once, and one that waits for another device sooner than its interval', () => {
    const t = [{ id: 1, intervalSec: 3600 }, { id: 2, intervalSec: 3600 }];
    expect(pickDue(t, new Map([[2, 100_000]]), new Map(), 110_000).map((x) => x.id)).toEqual([1]);
    expect(pickDue(t, new Map([[1, 100_000], [2, 100_000]]), new Map([[2, 120_000]]), 120_000).map((x) => x.id)).toEqual([2]);
  });

  it('pings no more than so many at once', async () => {
    let now = 0;
    let most = 0;
    await probeAll(Array.from({ length: 100 }, (_, i) => ask(i + 1)), {
      ping: async () => { now++; most = Math.max(most, now); await wait(); now--; return { result: 'fail' } as PingResult; },
      pingFromRouter: async () => new Map(),
    });
    expect(most).toBe(PING_CONCURRENCY);
  });

  it('opens one session per router, and asks no more routers than that at once', async () => {
    const calls: number[] = [];
    let now = 0;
    let most = 0;
    const asks = Array.from({ length: 60 }, (_, i) => ask(i + 1, { self: false, routerId: (i % 12) + 1 }));
    const out = await probeAll(asks, {
      ping: async () => { throw new Error('not from here'); },
      pingFromRouter: async (id, list) => {
        calls.push(id); now++; most = Math.max(most, now); await wait(); now--;
        return new Map(list.map((a): [string, PingResult] => [a, { result: 'ok', latencyMs: 1 }]));
      },
    });
    expect(calls.sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(most).toBe(ROUTER_CONCURRENCY);
    expect(out.size).toBe(60);
  });

  it('what a router had no time for has no result, so it stays due', async () => {
    const out = await probeAll([ask(1, { self: false, routerId: 9 }), ask(2, { self: false, routerId: 9 })], {
      ping: jest.fn(), pingFromRouter: async (_id, list) => new Map([[list[0], { result: 'fail' } as PingResult]]),
    });
    expect([...out.keys()]).toEqual([1]);
  });
});

describe('the second opinion', () => {
  const routerPing = jest.fn(async (_id: number, list: readonly string[]) => new Map(list.map((a): [string, PingResult] => [a, { result: 'ok', latencyMs: 1 }])));
  beforeEach(() => routerPing.mockClear());
  const fail = async (): Promise<PingResult> => ({ result: 'fail' });

  it('asks the router about a target MikroMan never heard', async () => {
    const out = await probeAll([ask(1, { routerId: 9 })], { ping: fail, pingFromRouter: routerPing });
    expect(out.get(1)).toMatchObject({ result: 'ok', via: 'router', viaDeviceId: 9 });
  });
  it('doesn\'t bother it about one that used to answer MikroMan', async () => {
    const out = await probeAll([ask(1, { routerId: 9 }, { via: 'self', address: '192.0.2.1' })], { ping: fail, pingFromRouter: routerPing });
    expect(routerPing).not.toHaveBeenCalled();
    expect(out.get(1)).toEqual({ result: 'fail' });
  });
  it('asks the router first once it was the one that got an answer', async () => {
    const ping = jest.fn(fail);
    await probeAll([ask(1, { routerId: 9 }, { via: 'router', address: '192.0.2.1' })], { ping, pingFromRouter: routerPing });
    expect(ping).not.toHaveBeenCalled();
  });
  it('a router that goes wrong doesn\'t take the other targets with it', async () => {
    const out = await probeAll([ask(1, { self: false, routerId: 9 }), ask(2)], { ping: fail, pingFromRouter: async () => { throw new Error('Invalid encrypted text format'); } });
    expect(out.get(1)).toEqual({ result: 'unknown', reason: 'cannot_ping' });
    expect(out.get(2)).toEqual({ result: 'fail' });
  });
  it('can\'t tell about a target behind a jump host with no router to ask', async () => {
    const out = await probeAll([ask(1, { self: false })], { ping: fail, pingFromRouter: routerPing });
    expect(out.get(1)).toEqual({ result: 'unknown', reason: 'cannot_ping' });
  });
});

describe('a node\'s address', () => {
  const lookup = async (h: string) => (h === 'nas.example.com' ? ['192.0.2.9'] : h === 'sneaky.example.com' ? ['127.0.0.1'] : Promise.reject(new Error('no')));
  it('is an IP address or a name that leads to one', async () => {
    expect(await resolveNodeAddress('192.0.2.1', lookup)).toBe('192.0.2.1');
    expect(await resolveNodeAddress('https://nas.example.com/login', lookup)).toBe('192.0.2.9');
  });
  it('is never inside MikroMan', async () => {
    for (const a of ['127.0.0.1', '::1', '169.254.169.254', '224.0.0.1', 'redis', 'localhost', 'sneaky.example.com', 'gone.example.com', '-f', 'a b']) {
      expect(await resolveNodeAddress(a, lookup)).toBeNull();
    }
  });
});

describe('what a node is behind', () => {
  const links = { devices: new Map([[2, new Set([10])], [3, new Set([11])]]), nodes: new Map([[1, new Set([2, 3])], [2, new Set([1])], [3, new Set([1])]]) };
  it('follows hand-drawn links through other nodes', () => {
    expect(reach(1, links, () => 'up')).toEqual({ devices: [10, 11], cut: false, unsure: false });
  });
  it('not through one that is offline itself', () => {
    expect(reach(1, links, (n) => (n === 2 ? 'down' : 'up'))).toEqual({ devices: [11], cut: true, unsure: false });
  });

  const dev = (id: number, status = 'online', failing = false) => ({ id, name: `d${id}`, depth: 0, status, failing });
  const way = (chain: ReturnType<typeof dev>[], fresh = true) => ({ chain, freshSince: () => fresh });
  it('is behind something only when every way is', () => {
    expect(judgeWays([way([dev(1, 'offline')])], false, false)).toEqual({ kind: 'behind', deviceId: 1 });
    expect(judgeWays([way([dev(1), dev(2, 'offline')])], false, false)).toEqual({ kind: 'behind', deviceId: 2 });
    expect(judgeWays([way([dev(1, 'online', true)])], false, false)).toEqual({ kind: 'behind', deviceId: 1 });
    expect(judgeWays([way([dev(1, 'offline')]), way([dev(2)])], false, false)).toEqual({ kind: 'alone' });
    expect(judgeWays([], true, false)).toEqual({ kind: 'behind', deviceId: null });
    expect(judgeWays([], false, false)).toEqual({ kind: 'alone' });
  });
  it('checks one that hasn\'t been polled since', () => {
    expect(judgeWays([way([dev(1)], false)], false, false)).toEqual({ kind: 'check', deviceId: 1 });
    expect(judgeWays([way([dev(1, 'offline')]), way([dev(2)], false)], false, false)).toEqual({ kind: 'check', deviceId: 2 });
    expect(judgeWays([], false, true)).toEqual({ kind: 'check', deviceId: null });
  });
});
