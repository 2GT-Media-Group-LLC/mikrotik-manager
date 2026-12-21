jest.mock('../../config/database', () => ({ query: jest.fn() }));
import { query } from '../../config/database';
import { backupFleet, backupConcurrency, fleetBackupRun, startFleetBackup } from '../fleetBackup';
import { isBackupConcurrency, isTimeoutFailure } from '../../utils/fleetBackup';

const setting = (v: unknown) => (query as jest.Mock).mockResolvedValue(v === undefined ? [] : [{ value: v }]);
const devices = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ id: from + i, name: `r${from + i}` }));
const tick = () => new Promise((r) => { setTimeout(r, 2); });
const timeout = () => new Error('Timed out while waiting for handshake');

/** A backup that records how many ran together. */
function counter() {
  const c = { now: 0, peak: 0, backup: async () => { c.now++; c.peak = Math.max(c.peak, c.now); await tick(); c.now--; } };
  return c;
}

beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); setting(4); });
afterEach(() => jest.restoreAllMocks());

describe('backing up a fleet', () => {
  it('runs as many at once as the setting says', async () => {
    setting(3);
    const c = counter();
    const results = await backupFleet(devices(12), c.backup);
    expect(c.peak).toBe(3);
    expect(results.map((r) => r.id)).toEqual(devices(12).map((d) => d.id));
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('backs up one after another when set to 1', async () => {
    setting(1);
    const c = counter();
    await backupFleet(devices(5), c.backup);
    expect(c.peak).toBe(1);
  });

  it('shares the limit between two runs, and finishes both', async () => {
    setting(2);
    const c = counter();
    const [a, b] = await Promise.all([backupFleet(devices(6), c.backup), backupFleet(devices(6, 100), c.backup)]);
    expect(c.peak).toBe(2);
    expect(a.length + b.length).toBe(12);
  });

  it('uses 4 when the setting is missing, unusable or unreadable', async () => {
    for (const v of [undefined, 0, 21, 2.5, '3', null]) { setting(v); expect(await backupConcurrency()).toBe(4); }
    (query as jest.Mock).mockRejectedValue(new Error('db down'));
    expect(await backupConcurrency()).toBe(4);
  });

  it('tries a device that timed out once more, after the others', async () => {
    const order: number[] = [];
    const results = await backupFleet(devices(6), async (d) => {
      order.push(d.id);
      if (d.id === 1 && order.filter((x) => x === 1).length === 1) throw timeout();
    });
    expect(order).toEqual([1, 2, 3, 4, 5, 6, 1]);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('says a device failed twice, and does not retry a refused login', async () => {
    const calls: number[] = [];
    const done: number[] = [];
    const results = await backupFleet(devices(3), async (d) => {
      calls.push(d.id);
      if (d.id === 1) throw timeout();
      if (d.id === 2) throw new Error('All configured authentication methods failed');
    }, (r) => done.push(r.id));
    expect(calls.sort()).toEqual([1, 1, 2, 3]);
    expect(results[0]).toEqual({ id: 1, name: 'r1', ok: false, error: 'Timed out while waiting for handshake (tried twice)' });
    expect(results[1].error).toBe('All configured authentication methods failed');
    // Each device is counted once, with its final outcome.
    expect(done.sort()).toEqual([1, 2, 3]);
  });

  it('answers for no devices', async () => { expect(await backupFleet([], async () => {})).toEqual([]); });
});

describe('a background run', () => {
  it('counts up, ends with every outcome, and is only shown to who started it', async () => {
    const run = startFleetBackup(devices(3), tick, 7);
    expect(run).toMatchObject({ total: 3, done: 0, running: true, results: [] });
    expect(fleetBackupRun(run.run_id, 8)).toBeNull();
    expect(fleetBackupRun('nope', 7)).toBeNull();
    for (let i = 0; i < 50 && run.running; i++) await tick();
    expect(fleetBackupRun(run.run_id, 7)).toMatchObject({ done: 3, running: false });
    expect(run.results).toHaveLength(3);
  });
});

describe('which failures are worth a second try', () => {
  it.each([
    'Timed out while waiting for handshake',
    'Timed out while waiting for handshake (backing up without SSH needs RouterOS 7.13 or later)',
    'over SSH: All configured authentication methods failed; over the API: could not authenticate - radius timeout (13)',
    'connect ETIMEDOUT 192.0.2.1:22', 'read ECONNRESET', 'Connection lost before handshake',
  ])('%s', (m) => expect(isTimeoutFailure(new Error(m))).toBe(true));

  it.each([
    'All configured authentication methods failed', 'connect ECONNREFUSED 192.0.2.1:22',
    'Host denied (verification failed)', 'the export was still running after 10 minutes',
  ])('not: %s', (m) => expect(isTimeoutFailure(new Error(m))).toBe(false));

  it('looks at the cause', () => {
    expect(isTimeoutFailure(new Error('no', { cause: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) }))).toBe(true);
    expect(isTimeoutFailure(undefined)).toBe(false);
  });
});

it('takes whole numbers from 1 to 20', () => {
  expect([1, 4, 20].every(isBackupConcurrency)).toBe(true);
  expect([0, 21, 1.5, '4', null, NaN].some(isBackupConcurrency)).toBe(false);
});
