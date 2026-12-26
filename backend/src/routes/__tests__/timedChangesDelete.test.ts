jest.mock('../../config/database');
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: import('express').Request, _res: unknown, next: () => void) => {
    req.user = { userId: 1, username: 'test', ...JSON.parse(String(req.headers['x-test-user'])) };
    if (req.headers['x-test-site']) (req as unknown as { siteId: number }).siteId = Number(req.headers['x-test-site']);
    next();
  },
}));
jest.mock('../../utils/siteAccess', () => ({
  ...jest.requireActual('../../utils/siteAccess'),
  roleOnDevice: jest.fn(),
}));
jest.mock('../../services/mikrotik/DeviceCollector', () => ({ DeviceCollector: jest.fn() }));
jest.mock('../../services/changeGuard/guardedRoute', () => ({ withGuardedChange: jest.fn() }));
jest.mock('../../services/changeGuard/deviceLock', () => ({ tryDeviceLock: jest.fn() }));
jest.mock('../../services/TimedChangeService', () => ({
  parseRevertAt: jest.fn(), reschedule: jest.fn(), cancel: jest.fn(), changeBackNow: jest.fn(), finishChangeBack: jest.fn(), plannedChangeBack: jest.fn(),
  CHANGE_BACK_FROM: ['scheduled', 'missed', 'removed'],
}));

import express from 'express';
import request from 'supertest';
import routes from '../timedChanges';
import { query, queryOne } from '../../config/database';
import { roleOnDevice } from '../../utils/siteAccess';
import { DeviceCollector } from '../../services/mikrotik/DeviceCollector';
import { withGuardedChange } from '../../services/changeGuard/guardedRoute';
import { tryDeviceLock } from '../../services/changeGuard/deviceLock';
import { cancel, finishChangeBack } from '../../services/TimedChangeService';

// #700: finished timed changes can be removed from the history, never a
// scheduled one, never by a viewer, and without touching the switch.
const app = () => { const a = express(); a.use(express.json()); a.use('/api/timed-changes', routes); return a; };
const admin = JSON.stringify({ role: 'admin' });

const rows: Record<number, { id: number; device_id: number; status: string }> = {
  1: { id: 1, device_id: 30, status: 'failed' },
  2: { id: 2, device_id: 30, status: 'scheduled' },
  3: { id: 3, device_id: 40, status: 'done' },
};
// device 30: operator, device 40: viewer, device 50: no access
const roles: Record<number, string | null> = { 30: 'operator', 40: 'viewer', 50: null };

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(roleOnDevice).mockImplementation(async (_u, d) => roles[d] ?? null);
  jest.mocked(queryOne).mockImplementation((async (_sql: string, p: unknown[]) => rows[p[0] as number] ?? null) as never);
  jest.mocked(query).mockImplementation((async (sql: string) => {
    if (sql.includes('SELECT tc.id, tc.device_id FROM timed_changes')) {
      return [{ id: 1, device_id: 30 }, { id: 4, device_id: 30 }, { id: 3, device_id: 40 }];
    }
    return [];
  }) as never);
});

const deletes = () => jest.mocked(query).mock.calls.filter(([sql]) => String(sql).startsWith('DELETE FROM timed_changes'));

describe('DELETE /api/timed-changes/:id', () => {
  it('removes a finished one, only by its id and only while finished, without the switch', async () => {
    const res = await request(app()).delete('/api/timed-changes/1').set('x-test-user', admin);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/Nothing was changed on the switch/);
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0][1]).toEqual([1, ['done', 'failed', 'missed', 'cancelled', 'removed']]);
    expect(DeviceCollector).not.toHaveBeenCalled();
  });

  it('refuses one still scheduled', async () => {
    const res = await request(app()).delete('/api/timed-changes/2').set('x-test-user', admin);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Cancel it first/);
    expect(deletes()).toHaveLength(0);
  });

  it('refuses a viewer, and hides one on a switch the account can’t see', async () => {
    expect((await request(app()).delete('/api/timed-changes/3').set('x-test-user', admin)).status).toBe(403);
    expect((await request(app()).delete('/api/timed-changes/99').set('x-test-user', admin)).status).toBe(404);
    expect((await request(app()).delete('/api/timed-changes/abc').set('x-test-user', admin)).status).toBe(404);
    expect(deletes()).toHaveLength(0);
  });
});

describe('POST /api/timed-changes/clear-finished', () => {
  it('removes the finished ones on switches the account can change, and counts the rest', async () => {
    const res = await request(app()).post('/api/timed-changes/clear-finished').set('x-test-user', admin).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ removed: 2, skipped: 1 });
    expect(deletes()[0][1]).toEqual([[1, 4], ['done', 'failed', 'missed', 'cancelled', 'removed']]);
    const select = jest.mocked(query).mock.calls.find(([sql]) => String(sql).includes('SELECT tc.id'))!;
    expect(select[0]).toContain('tc.status = ANY($1::text[])');
  });

  it('keeps to the active site and a device when given', async () => {
    await request(app()).post('/api/timed-changes/clear-finished').set('x-test-user', admin).set('x-test-site', '3').send({ deviceId: 30 });
    const select = jest.mocked(query).mock.calls.find(([sql]) => String(sql).includes('SELECT tc.id'))!;
    expect(String(select[0])).toMatch(/tc\.device_id/);
    expect(String(select[0])).toMatch(/site_id/);
    expect(select[1]).toEqual([['done', 'failed', 'missed', 'cancelled', 'removed'], 30]);
    const bad = await request(app()).post('/api/timed-changes/clear-finished').set('x-test-user', admin).send({ deviceId: 'x' });
    expect(bad.status).toBe(400);
  });
});

// Recorded as done while the switch was putting itself back, entry and all,
// the timed change ran later with nobody watching it.
describe('POST /api/timed-changes/:id/change-back', () => {
  const result = { ok: true, message: 'Changed back now by test.' };
  const answer = async (outcome: { stands: boolean; reverting: boolean }) => {
    jest.mocked(withGuardedChange).mockImplementation((async (...a: unknown[]) => {
      const [, , res, , , , opts] = a as [unknown, unknown, { json: (b: unknown) => void }, unknown, unknown, unknown, { commit: (o: unknown, r: unknown) => Promise<object | undefined> }];
      res.json({ ...result, ...await opts.commit(outcome, result) });
    }) as never);
    return (await request(app()).post('/api/timed-changes/2/change-back').set('x-test-user', admin)).body;
  };

  it('is recorded once it stands', async () => {
    expect(await answer({ stands: true, reverting: false })).toEqual(result);
    expect(finishChangeBack).toHaveBeenCalledWith(rows[2], result);
  });

  it.each([['restoring itself', { stands: false, reverting: true }], ['maybe restoring itself', { stands: false, reverting: false }]])(
    'is not while the switch is %s', async (_what, outcome) => {
      expect(await answer(outcome)).toMatchObject({ ok: false, message: expect.stringMatching(/stays as it was/) });
      expect(finishChangeBack).not.toHaveBeenCalled();
    });
});

describe('POST /api/timed-changes/:id/cancel', () => {
  it('waits for another change on the switch, whose undo would put the entry back', async () => {
    const release = jest.fn();
    jest.mocked(DeviceCollector).mockImplementation(() => ({ connect: jest.fn(), disconnect: jest.fn() }) as never);
    jest.mocked(queryOne).mockImplementation((async (sql: string) => (sql.includes('FROM devices') ? { id: 30 } : rows[2])) as never);
    jest.mocked(tryDeviceLock).mockResolvedValueOnce(null).mockResolvedValueOnce(release);
    const post = () => request(app()).post('/api/timed-changes/2/cancel').set('x-test-user', admin);
    expect((await post()).status).toBe(409);
    expect(cancel).not.toHaveBeenCalled();
    expect((await post()).status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
