import type { ServerHealth, ServerSample } from '../services/api';
import { formatBytes } from './formatBytes';

/** What MikroMan Health shows for one figure: its line, and what it is now (#771). */
export interface HealthFigure {
  title: string;
  now: string;
  detail: string | null;
  /** Percent, or bytes when there's no total to take a percentage of. */
  unit: 'percent' | 'bytes';
  points: Array<{ at: number; value: number | null }>;
}

const MISSING = 'Not available';
const pct = (a: { used: number; total: number } | null) => (a && a.total > 0 ? (a.used / a.total) * 100 : null);
const round = (v: number) => `${v > 0 && v < 1 ? '<1' : Math.round(v)}%`;

function figure(samples: ServerSample[], title: string, value: (s: ServerSample) => number | null, detail: (s: ServerSample) => string | null, unit: HealthFigure['unit'] = 'percent'): HealthFigure {
  const last = samples[samples.length - 1];
  const now = last ? value(last) : null;
  return {
    title, unit,
    now: now === null ? MISSING : unit === 'bytes' ? formatBytes(now) : round(now),
    detail: last && now !== null ? detail(last) : null,
    points: samples.map((s) => ({ at: s.at, value: value(s) })),
  };
}

export function machineFigures(h: ServerHealth): HealthFigure[] {
  const swap = figure(h.samples, 'Swap', (s) => pct(s.swap), (s) => s.swap && `${formatBytes(s.swap.used)} of ${formatBytes(s.swap.total)}`);
  // None set up isn't the same as not knowing.
  if (h.samples[h.samples.length - 1]?.swap?.total === 0) swap.now = 'None set up';
  return [
    figure(h.samples, 'CPU', (s) => s.cpu, () => `of ${h.cpus} ${h.cpus === 1 ? 'core' : 'cores'}`),
    figure(h.samples, 'Memory', (s) => pct(s.memory), (s) => s.memory && `${formatBytes(s.memory.used)} of ${formatBytes(s.memory.total)}`),
    swap,
    figure(h.samples, 'Disk', (s) => s.disk?.usedPercent ?? null, (s) => s.disk && `${formatBytes(s.disk.free)} free of ${formatBytes(s.disk.total)}`),
  ];
}

export function backendFigures(h: ServerHealth): HealthFigure[] {
  return [
    figure(h.samples, 'Backend CPU', (s) => s.backendCpu, () => `of ${h.cpus} ${h.cpus === 1 ? 'core' : 'cores'}`),
    figure(h.samples, 'Backend Memory', (s) => s.backendMemory, () => (h.backendMemoryLimit ? `of ${formatBytes(h.backendMemoryLimit)} allowed` : null), 'bytes'),
  ];
}

export const MACHINE: Record<ServerHealth['machine'], { title: string; about: string }> = {
  server: {
    title: 'Server',
    about: 'The whole server MikroMan runs on: MikroMan, its databases, and anything else running there.',
  },
  node: {
    title: 'Kubernetes Node',
    about: 'The whole node MikroMan’s backend runs on, with everything else on it. The databases may be on another one. Disk is the backend’s own volume.',
  },
  vm: {
    title: 'Docker’s Virtual Machine',
    about: 'Docker runs in a virtual machine on this computer, and these are that machine’s figures, not the computer’s. They include every container in it.',
  },
};
