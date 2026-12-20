import { stepFailure, isPartialApply } from '../partialApply';
import { RouterOSError, RouterOSTrapError } from '../../mikrotik/RouterOSClient';

describe('stepFailure', () => {
  it('treats a !trap before any write as a plain rejection', () => {
    expect(isPartialApply(stepFailure(new RouterOSTrapError('no such item'), false))).toBe(false);
  });
  it('treats a failure before anything was sent as a plain rejection', () => {
    expect(isPartialApply(stepFailure(new RouterOSError('Not connected'), false))).toBe(false);
  });
  it.each([
    ['protocol error', new RouterOSError('Protocol error from device: reserved control byte 0xf8')],
    ['!fatal', new RouterOSError('Fatal error received')],
    ['timeout', new Error('Command timeout')],
    ['unknown error', new Error('boom')],
  ])('keeps the revert armed for an ambiguous first write (%s)', (_n, err) => {
    expect(isPartialApply(stepFailure(err, false))).toBe(true);
  });
  it('is partial once anything was written, even for a !trap', () => {
    expect(isPartialApply(stepFailure(new RouterOSTrapError('bad'), true))).toBe(true);
  });
});

describe('applySteps', () => {
  const { applySteps, afterWrites } = jest.requireActual('../partialApply') as typeof import('../partialApply');
  const plan = ['a', 'b', 'c'];
  const writer = (failAt: number, err: Error) => {
    const done: string[] = [];
    return { done, write: async (s: string) => { if (done.length === failAt) throw err; done.push(s); } };
  };

  it.each([1, 2])('a failure after %i write(s) is partial, whatever the error', async (n) => {
    const w = writer(n, new RouterOSTrapError('already have such item'));
    const err = await applySteps(plan, w.write).catch((e: unknown) => e);
    expect(w.done).toHaveLength(n);
    expect(isPartialApply(err)).toBe(true);
    expect((err as Error).message).toBe('already have such item');
  });

  it('a refused first write is not partial; a lost reply to it is', async () => {
    expect(isPartialApply(await applySteps(plan, writer(0, new RouterOSTrapError('bad value')).write).catch((e: unknown) => e))).toBe(false);
    expect(isPartialApply(await applySteps(plan, writer(0, new Error('Read timeout waiting for API response')).write).catch((e: unknown) => e))).toBe(true);
  });

  it('carries what was written across the runs of one change', async () => {
    const state = { wrote: false };
    await applySteps(['a'], async () => undefined, state);
    const err = await applySteps(['b'], async () => { throw new RouterOSTrapError('no such item'); }, state).catch((e: unknown) => e);
    expect(isPartialApply(err)).toBe(true);
  });

  it('an empty plan writes nothing and stays clean', async () => {
    const state = { wrote: false };
    await applySteps([], async () => undefined, state);
    expect(state.wrote).toBe(false);
  });

  it('afterWrites makes a later error partial only once something was written', () => {
    const e = new Error('waiting for the instance timed out');
    expect(afterWrites(e, { wrote: false })).toBe(e);
    expect(isPartialApply(afterWrites(e, { wrote: true }))).toBe(true);
  });
});
