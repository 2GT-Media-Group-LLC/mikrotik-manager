import { expect, it } from 'vitest';
import { lastHourResourcePeaks } from './resourceHistory';

it('plots peaks in their five-minute windows and leaves missed polls blank', () => {
  const { cpu, memory } = lastHourResourcePeaks([
    { time: '2026-12-01T10:45:00Z', cpu_load: 20, cpu_load_peak: 65, memory_total: 400, memory_used: 160, memory_used_peak: 200 },
    { time: '2026-12-01T10:50:00Z', memory_used: 300, memory_total: 400 },
    { time: '2026-12-01T10:55:00Z', cpu_load: 0, cpu_load_peak: 0 },
    { time: '2026-12-01T11:00:00Z', cpu_load: 2, memory_used_peak: 0, memory_total: 400 },
  ], Date.parse('2026-12-01T10:58:00Z'));

  expect(cpu).toHaveLength(13);
  expect(cpu.slice(-4).map(({ percent }) => percent)).toEqual([65, null, 0, 2]);
  expect(memory.slice(-4)).toEqual([
    { time: Date.parse('2026-12-01T10:45:00Z'), percent: 50, memory: { used: 200, total: 400 } },
    { time: Date.parse('2026-12-01T10:50:00Z'), percent: 75, memory: { used: 300, total: 400 } },
    { time: Date.parse('2026-12-01T10:55:00Z'), percent: null },
    { time: Date.parse('2026-12-01T11:00:00Z'), percent: 0, memory: { used: 0, total: 400 } },
  ]);
});

it('ignores samples outside the hour and invalid loads', () => {
  const { cpu, memory } = lastHourResourcePeaks([
    { time: '2026-12-01T09:55:00Z', cpu_load_peak: 20 },
    { time: '2026-12-01T10:55:00Z', cpu_load_peak: -1, memory_used: 10, memory_total: 0 },
    { time: '2026-12-01T11:00:00Z', cpu_load_peak: 101, memory_used_peak: 500, memory_total: 400 },
  ], Date.parse('2026-12-01T10:58:00Z'));

  expect([...cpu, ...memory].every((point) => point.percent === null && point.memory === undefined)).toBe(true);
});
