import { describe, expect, it } from 'vitest';
import type { ServerHealth, ServerSample } from '../services/api';
import { backendFigures, machineFigures } from './serverHealth';
import { sessionNote } from '../components/settings/StorageCard';

const GB = 1024 ** 3;
const sample = (over: Partial<ServerSample> = {}): ServerSample => ({
  at: 1, cpu: 12.4, memory: { used: 2 * GB, total: 8 * GB }, swap: { used: GB, total: 4 * GB },
  disk: { total: 100 * GB, free: 9 * GB, usedPercent: 91 }, backendCpu: 0.4, backendMemory: 300 * 1024 ** 2, ...over,
});
const health = (s: ServerSample[], over: Partial<ServerHealth> = {}): ServerHealth => ({ machine: 'server', cpus: 4, backendMemoryLimit: null, samples: s, ...over });
const now = (h: ServerHealth) => [...machineFigures(h), ...backendFigures(h)].map((f) => f.now);

describe('MikroMan Health figures (#771)', () => {
  it('shows the last reading, with what it is of', () => {
    expect(now(health([sample({ cpu: 99 }), sample()]))).toEqual(['12%', '25%', '25%', '91%', '<1%', '300.0 MB']);
    expect(machineFigures(health([sample()])).map((f) => f.detail)).toEqual(['of 4 cores', '2.00 GB of 8.00 GB', '1.00 GB of 4.00 GB', '9.00 GB free of 100.00 GB']);
    expect(backendFigures(health([sample()], { backendMemoryLimit: GB }))[1].detail).toBe('of 1.00 GB allowed');
  });

  it('says so when a figure cannot be read, instead of showing zero', () => {
    const none = sample({ cpu: null, memory: null, swap: null, disk: null, backendCpu: null, backendMemory: null });
    expect(now(health([none]))).toEqual(Array(6).fill('Not available'));
    expect(now(health([]))).toEqual(Array(6).fill('Not available'));
    expect(machineFigures(health([none]))[0].points).toEqual([{ at: 1, value: null }]);
  });

  it('tells no swap from unknown swap', () => {
    const f = machineFigures(health([sample({ swap: { used: 0, total: 0 } })]))[2];
    expect([f.now, f.detail, f.points[0].value]).toEqual(['None set up', null, null]);
  });
});

describe('what the Storage card says about the session log', () => {
  const note = (s: Parameters<typeof sessionNote>[0]) => sessionNote(s, () => 'Jan 7');
  it('fits how it is stored', () => {
    expect(note({ byDay: true, waiting: null, oldUntil: null })).not.toContain('before the update');
    expect(note({ byDay: true, waiting: null, oldUntil: 'x' })).toContain('goes on Jan 7');
    expect(note({ byDay: false, waiting: 'no-room', oldUntil: null })).toContain('Clear it once');
    expect(note({ byDay: false, waiting: 'working', oldUntil: null })).toContain('in the background');
  });
});
