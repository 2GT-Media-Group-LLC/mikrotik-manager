import { describe, it, expect } from 'vitest';
import { fleetActionSummary, followBackupRun } from './fleetAction';

describe('fleetActionSummary (#392)', () => {
  it('names each device that failed, with its reason', () => {
    const s = fleetActionSummary('Backed up', {
      total: 5,
      results: [
        { id: 1, name: 'EDW-R1', ok: true },
        { id: 2, name: 'EDW-SW2', ok: false, error: 'All configured authentication methods failed' },
        { id: 3, name: 'EDW-AP1', ok: false, error: 'connect ECONNREFUSED 10.0.0.3:22' },
        { id: 4, name: 'EDW-SW1', ok: true },
        { id: 5, name: 'EDW-AP2', ok: false },
      ],
    });
    expect(s.text).toBe('Backed up 2/5 devices');
    expect(s.tone).toBe('warn');
    expect(s.failures).toEqual([
      { id: 3, name: 'EDW-AP1', error: 'connect ECONNREFUSED 10.0.0.3:22' },
      { id: 5, name: 'EDW-AP2', error: 'No reason given' },
      { id: 2, name: 'EDW-SW2', error: 'All configured authentication methods failed' },
    ]);
  });

  it('is good when all worked and bad when none did', () => {
    expect(fleetActionSummary('Synced', { total: 1, results: [{ name: 'R1', ok: true }] }))
      .toEqual({ text: 'Synced 1/1 device', tone: 'good', failures: [] });
    expect(fleetActionSummary('Synced', { total: 2, results: [{ name: 'A', ok: false, error: 'x' }, { name: 'B', ok: false, error: 'y' }] }).tone)
      .toBe('bad');
  });
});

describe('followBackupRun', () => {
  const run = (done: number, running: boolean, error?: string) => ({ run_id: 'a', total: 3, done, running, results: [], error });
  const now = async () => {};

  it('reports progress until the run ends', async () => {
    const reads = [run(1, true), run(3, false)];
    const seen: number[] = [];
    const end = await followBackupRun(run(0, true), async () => reads.shift()!, (r) => seen.push(r.done), now);
    expect(seen).toEqual([0, 1]);
    expect(end.done).toBe(3);
  });

  it('survives a dropped request, but not a run the server no longer knows', async () => {
    let n = 0;
    const flaky = async () => { if (n++ === 0) throw new Error('Network Error'); return run(3, false); };
    await expect(followBackupRun(run(0, true), flaky, () => {}, now)).resolves.toMatchObject({ done: 3 });
    let calls = 0;
    const gone = async () => { calls++; throw Object.assign(new Error('gone'), { response: { status: 404 } }); };
    await expect(followBackupRun(run(0, true), gone, () => {}, now)).rejects.toThrow('gone');
    expect(calls).toBe(1);
  });

  it('gives up after five failed reads, and says why a run stopped', async () => {
    let calls = 0;
    await expect(followBackupRun(run(0, true), async () => { calls++; throw new Error('Network Error'); }, () => {}, now)).rejects.toThrow('Network Error');
    expect(calls).toBe(5);
    await expect(followBackupRun(run(1, false, 'stopped'), async () => run(1, false), () => {}, now)).rejects.toThrow('stopped');
  });
});
