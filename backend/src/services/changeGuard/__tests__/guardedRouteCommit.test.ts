/**
 * withGuardedChange's commit: MikroMan records a change once the
 * guard's outcome is known, not inside the writer while the device may still
 * put itself back, and a failed record is reported rather than swallowed.
 */
jest.mock('../../../config/database', () => ({
  queryOne: jest.fn(async () => ({ id: 3, name: 'branch', ip_address: '192.0.2.3' })),
  query: jest.fn(async () => []),
}));
jest.mock('../../mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn().mockImplementation(() => ({ connect: async () => undefined, disconnect: () => undefined })),
}));
let mockOutcome: Record<string, unknown> = {};
jest.mock('../ChangeGuard', () => ({
  GuardRequiredError: class extends Error {},
  withSafeApply: async (_d: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ ...mockOutcome, result: await fn() }),
}));
let mockPreview: object | null = null;
jest.mock('../../../utils/previewContext', () => ({ previewContext: () => mockPreview }));

import { withGuardedChange } from '../guardedRoute';

function fakeRes() {
  const r = { code: 200, body: undefined as unknown, status(n: number) { r.code = n; return r; }, json(b: unknown) { r.body = b; return r; } };
  return r;
}
const req = { body: {}, query: {}, user: { userId: 1 } } as never;
const meta = { kind: 'test', summary: 'test' };

beforeEach(() => { mockPreview = null; jest.spyOn(console, 'log').mockImplementation(() => undefined); jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('withGuardedChange commit', () => {
  it.each([
    ['confirmed', { confirmed: true, autoReverting: false }, { stands: true, reverting: false }],
    ['applied unprotected', { confirmed: false, autoReverting: false, unprotectedReason: 'no API' }, { stands: true, reverting: false }],
    ['being undone', { confirmed: false, autoReverting: true }, { stands: false, reverting: true }],
    ['disarm unconfirmed', { confirmed: true, autoReverting: false, revertMayFireAt: '2026-12-19T12:00:00Z' }, { stands: false, reverting: false }],
    ['ran into the timer', { confirmed: false, autoReverting: true, revertMayFireAt: '2026-12-19T12:00:00Z' }, { stands: false, reverting: false }],
  ])('tells the route the outcome once it is known: %s', async (_n, outcome, expected) => {
    mockOutcome = outcome;
    const order: string[] = [];
    const commit = jest.fn(async () => { order.push('commit'); return { recorded: true }; });
    const res = fakeRes();
    await withGuardedChange(3, req, res as never, meta, async () => { order.push('apply'); return { message: 'ok' }; }, undefined, { commit });
    expect(commit).toHaveBeenCalledWith(expected, { message: 'ok' });
    expect(order).toEqual(['apply', 'commit']);
    expect(res.code).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ message: 'ok', recorded: true }));
  });

  it('reports a record that failed, with the guard state, instead of swallowing it', async () => {
    mockOutcome = { confirmed: true, autoReverting: false };
    const res = fakeRes();
    await withGuardedChange(3, req, res as never, meta, async () => ({ message: 'ok' }), undefined,
      { commit: async () => { throw new Error('database is down'); } });
    expect(res.code).toBe(500);
    expect(res.body).toEqual(expect.objectContaining({
      error: expect.stringMatching(/was made on branch, but MikroMan couldn't record it: database is down/),
      guard: expect.objectContaining({ confirmed: true, auto_reverting: false }),
    }));
  });

  it('records nothing in a preview', async () => {
    mockPreview = {};
    const commit = jest.fn();
    const res = fakeRes();
    await withGuardedChange(3, req, res as never, meta, async () => ({ message: 'ok' }), undefined, { commit });
    expect(commit).not.toHaveBeenCalled();
    expect(res.body).toEqual({ message: 'ok' });
  });

  it('records nothing when the writer failed', async () => {
    mockOutcome = { confirmed: true, autoReverting: false };
    const commit = jest.fn();
    const res = fakeRes();
    await withGuardedChange(3, req, res as never, meta, async () => { throw new Error('boom'); }, undefined, { commit });
    expect(commit).not.toHaveBeenCalled();
    expect(res.code).toBe(500);
  });
});
