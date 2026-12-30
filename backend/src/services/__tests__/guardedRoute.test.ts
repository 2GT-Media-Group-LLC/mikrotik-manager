/**
 * withGuardedChange (services/changeGuard/guardedRoute.ts): a route's own
 * refusal from inside a guarded change keeps its status, and the route hears
 * whether its change stands (afterApplied) or is being put back
 * (afterReverting), so what it records in the manager follows the device.
 */
jest.mock('../../config/database', () => ({
  queryOne: jest.fn(async () => ({ id: 1, name: 'hub', ip_address: '192.0.2.1' })),
}));
jest.mock('../mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn().mockImplementation(() => ({ connect: jest.fn(async () => undefined), disconnect: jest.fn() })),
}));
jest.mock('../changeGuard/pathModel', () => ({ captureSnapshot: jest.fn() }));
jest.mock('../changeGuard/analyzeChange', () => ({ analyzeChange: jest.fn() }));
type Outcome = { result?: unknown; confirmed: boolean; autoReverting: boolean; revertMayHaveFired?: boolean };
let mockOutcome: (result: unknown) => Outcome = (result) => ({ result, confirmed: true, autoReverting: false });
jest.mock('../changeGuard/ChangeGuard', () => ({
  GuardRequiredError: class GuardRequiredError extends Error { readonly code = 'guard_required'; },
  // As the real one: the change's own error comes back out once the device is found reachable.
  withSafeApply: jest.fn(async (_d: unknown, _m: unknown, apply: () => Promise<unknown>) => mockOutcome(await apply())),
}));

import type { Request, Response } from 'express';
import { GuardedRefusal, withGuardedChange } from '../changeGuard/guardedRoute';
import { runInPreview } from '../../utils/previewContext';
import { PartialApplyRevertError } from '../changeGuard/partialApply';

function fakeRes(): Response & { body: unknown } {
  const res: { statusCode: number; body: unknown; status?: unknown; json?: unknown } = { statusCode: 200, body: undefined };
  res.status = jest.fn((n: number) => { res.statusCode = n; return res; });
  res.json = jest.fn((b: unknown) => { res.body = b; return res; });
  return res as unknown as Response & { body: unknown };
}
const req = { body: {}, query: {}, user: { userId: 1 } } as unknown as Request;
const meta = { kind: 'test.change', summary: 'A change' };

describe('withGuardedChange', () => {
  beforeEach(() => { mockOutcome = (result) => ({ result, confirmed: true, autoReverting: false }); });

  it("answers a route's refusal with its own status and body", async () => {
    const res = fakeRes();
    await withGuardedChange(1, req, res, meta, async () => { throw new GuardedRefusal(409, { error: 'Taken meanwhile.', code: 'taken' }); });
    expect([res.statusCode, res.body]).toEqual([409, { error: 'Taken meanwhile.', code: 'taken' }]);
  });

  it('answers a refusal in a preview the same way', async () => {
    const res = fakeRes();
    await runInPreview({ steps: [], skippedDbWrites: 0 }, () => withGuardedChange(1, req, res, meta, async () => {
      throw new GuardedRefusal(409, { error: 'Taken meanwhile.' });
    }));
    expect([res.statusCode, res.body]).toEqual([409, { error: 'Taken meanwhile.' }]);
  });

  it('runs afterApplied once the change stands, never afterReverting', async () => {
    const res = fakeRes();
    const afterReverting = jest.fn(async () => ({ undone: true }));
    await withGuardedChange(1, req, res, meta, async () => ({ message: 'done' }), undefined, {
      afterApplied: async () => ({ kept: true }), afterReverting,
    });
    expect(res.body).toMatchObject({ message: 'done', kept: true, guard: { confirmed: true, auto_reverting: false } });
    expect(afterReverting).not.toHaveBeenCalled();
  });

  it('runs afterReverting when the change is being put back, never afterApplied, and says whether the revert may have run', async () => {
    const afterApplied = jest.fn(async () => ({ kept: true }));
    for (const mayHaveFired of [false, true]) {
      mockOutcome = (result) => ({ result, confirmed: false, autoReverting: true, ...(mayHaveFired ? { revertMayHaveFired: true } : {}) });
      const res = fakeRes();
      const afterReverting = jest.fn(async () => ({ message: 'put back', undone: true }));
      await withGuardedChange(1, req, res, meta, async () => ({ message: 'done' }), undefined, { afterApplied, afterReverting });
      expect(afterReverting).toHaveBeenCalledWith({ mayHaveFired });
      expect(res.body).toMatchObject({ message: 'put back', undone: true, guard: { confirmed: false, auto_reverting: true } });
    }
    expect(afterApplied).not.toHaveBeenCalled();
  });

  it('runs afterReverting when the connection went with the change, so there is no result', async () => {
    mockOutcome = () => ({ result: undefined, confirmed: false, autoReverting: true });
    const res = fakeRes();
    const afterReverting = jest.fn(async () => ({ undone: true }));
    await withGuardedChange(1, req, res, meta, async () => ({ message: 'done' }), undefined, { afterReverting });
    expect(afterReverting).toHaveBeenCalledWith({ mayHaveFired: false });
    expect(res.body).toMatchObject({ undone: true, message: expect.stringMatching(/^Contact with the device was lost/) });
  });

  it('keeps what afterReverting says about a change that took the connection with it', async () => {
    mockOutcome = () => ({ result: undefined, confirmed: false, autoReverting: true });
    const res = fakeRes();
    await withGuardedChange(1, req, res, meta, async () => ({}), undefined, { afterReverting: async () => ({ message: 'put back, link them again' }) });
    expect(res.body).toMatchObject({ message: 'put back, link them again', guard: { auto_reverting: true } });
  });

  it('runs afterReverting when a part-applied change is left to restore itself', async () => {
    mockOutcome = () => { throw new PartialApplyRevertError('Half done.', null, new Date(0)); };
    const res = fakeRes();
    const afterReverting = jest.fn(async () => ({}));
    await withGuardedChange(1, req, res, meta, async () => ({}), undefined, { afterReverting });
    expect(afterReverting).toHaveBeenCalledWith({ mayHaveFired: false });
    expect(res.statusCode).toBe(500);
  });

  it("still answers with the guard block when afterApplied fails, saying so, and logs why", async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const res = fakeRes();
      await withGuardedChange(1, req, res, meta, async () => ({ message: 'done' }), undefined, {
        afterApplied: async () => { throw new Error('database\nwent away'); },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({ message: 'done', follow_up_failed: true, guard: { confirmed: true, auto_reverting: false } });
      expect(res.body).not.toHaveProperty('undo_failed');
      expect(warn).toHaveBeenCalledWith('[guard] test.change: the follow-up after the change failed: database\u2423went away');
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('still says the change is being put back when afterReverting fails, and that the undo failed', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      mockOutcome = (result) => ({ result, confirmed: false, autoReverting: true });
      const res = fakeRes();
      await withGuardedChange(1, req, res, meta, async () => ({ message: 'done' }), undefined, {
        afterReverting: async () => { throw new Error('database went away'); },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({ message: 'done', undo_failed: true, guard: { confirmed: false, auto_reverting: true } });
      expect(res.body).not.toHaveProperty('follow_up_failed');
      expect(warn).toHaveBeenCalledWith('[guard] test.change: undoing after a revert failed: database went away');
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('says the undo failed when a part-applied change is left to restore itself and afterReverting fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mockOutcome = () => { throw new PartialApplyRevertError('Half done.', null, new Date(0)); };
      const res = fakeRes();
      await withGuardedChange(1, req, res, meta, async () => ({}), undefined, { afterReverting: async () => { throw new Error('gone'); } });
      expect(res.statusCode).toBe(500);
      expect(res.body).toMatchObject({ error: 'Half done.', undo_failed: true, guard: { auto_reverting: true } });
    } finally {
      warn.mockRestore();
    }
  });

  it('answers a route without hooks exactly as before', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const res = fakeRes();
      await withGuardedChange(1, req, res, meta, async () => ({ message: 'done' }));
      expect(res.body).toEqual({ message: 'done', guard: {
        protected: true, confirmed: true, auto_reverting: false, unprotected_reason: null, revert_may_fire_at: null, mode: null, mode_note: null,
      } });
      mockOutcome = () => { throw new PartialApplyRevertError('Half done.', null, new Date(0)); };
      const partial = fakeRes();
      await withGuardedChange(1, req, partial, meta, async () => ({}));
      expect(partial.body).toEqual({ error: 'Half done.', guard: { protected: true, confirmed: false, auto_reverting: true, revert_may_fire_at: new Date(0).toISOString() } });
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('runs neither in a preview', async () => {
    const res = fakeRes();
    const afterApplied = jest.fn(async () => ({}));
    const afterReverting = jest.fn(async () => ({}));
    await runInPreview({ steps: [], skippedDbWrites: 0 }, () => withGuardedChange(1, req, res, meta, async () => ({ message: 'would do' }), undefined, {
      afterApplied, afterReverting,
    }));
    expect(res.body).toEqual({ message: 'would do' });
    expect(afterApplied).not.toHaveBeenCalled();
    expect(afterReverting).not.toHaveBeenCalled();
  });
});
