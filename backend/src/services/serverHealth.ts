// The machine MikroMan runs on, and MikroMan's own backend, over the last hour
// (#771). Kept in memory: a reading every 30 seconds, gone at a restart.

import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import * as os from 'os';
import { diskSpace, type DiskSpace } from './diskSpace';
import {
  containerMemory, cpuPercent, keyed, machineKind, parseMeminfo, parseProcStat, single, type Amount, type CpuTimes,
} from '../utils/serverStats';

const EVERY_MS = 30_000;
const KEEP_MS = 60 * 60_000;

export interface Sample {
  at: number;
  /** The whole machine, percent of all its CPUs. */
  cpu: number | null;
  memory: Amount | null;
  swap: Amount | null;
  disk: DiskSpace | null;
  /** This container only: percent of all the machine's CPUs, and bytes. */
  backendCpu: number | null;
  backendMemory: number | null;
}

export interface ServerHealth {
  machine: 'server' | 'node' | 'vm';
  cpus: number;
  /** The most memory this container may use, when it has a limit. */
  backendMemoryLimit: number | null;
  samples: Sample[];
}

const read = (file: string): Promise<string | null> => readFile(file, 'utf8').catch(() => null);

/** CPU time this container has used (ms), its memory, and its limit: cgroup v2, else v1. */
async function container(): Promise<{ cpuMs: number | null; memory: number | null; limit: number | null }> {
  const v2 = '/sys/fs/cgroup';
  // Only a container's own cgroup has memory.current; the machine's root doesn't.
  const current = single(await read(`${v2}/memory.current`));
  if (current !== null) {
    const [cpu, stat, max] = await Promise.all([read(`${v2}/cpu.stat`), read(`${v2}/memory.stat`), read(`${v2}/memory.max`)]);
    const us = keyed(cpu, 'usage_usec');
    return { cpuMs: us === null ? null : us / 1000, memory: containerMemory(current, keyed(stat, 'inactive_file')), limit: single(max) };
  }
  // v1 shows the machine's own there outside a container.
  if (!existsSync('/.dockerenv') && !process.env.KUBERNETES_SERVICE_HOST) return { cpuMs: null, memory: null, limit: null };
  const [cpu, usage, stat, max] = await Promise.all([
    read(`${v2}/cpuacct/cpuacct.usage`), read(`${v2}/memory/memory.usage_in_bytes`), read(`${v2}/memory/memory.stat`), read(`${v2}/memory/memory.limit_in_bytes`),
  ]);
  const ns = single(cpu);
  return { cpuMs: ns === null ? null : ns / 1e6, memory: containerMemory(single(usage), keyed(stat, 'total_inactive_file')), limit: single(max) };
}

const samples: Sample[] = [];
let limit: number | null = null;
let before: { at: number; cpu: CpuTimes | null; containerMs: number | null } | null = null;
let timer: NodeJS.Timeout | null = null;

export async function takeSample(now = Date.now()): Promise<void> {
  const [stat, meminfo, own, disk] = await Promise.all([read('/proc/stat'), read('/proc/meminfo'), container(), diskSpace(now)]);
  const cpu = stat === null ? null : parseProcStat(stat);
  const { memory, swap } = meminfo === null ? { memory: null, swap: null } : parseMeminfo(meminfo);
  const ms = before && own.cpuMs !== null && before.containerMs !== null ? own.cpuMs - before.containerMs : null;
  const elapsed = before ? now - before.at : 0;
  limit = own.limit !== null && memory && own.limit < memory.total ? own.limit : null;
  samples.push({
    at: now,
    cpu: cpuPercent(before?.cpu ?? null, cpu),
    memory,
    swap,
    disk,
    backendCpu: ms !== null && ms >= 0 && elapsed > 0 ? Math.min(100, (ms / elapsed / os.cpus().length) * 100) : null,
    backendMemory: own.memory,
  });
  before = { at: now, cpu, containerMs: own.cpuMs };
  while (samples.length && samples[0].at < now - KEEP_MS) samples.shift();
}

export function startServerHealth(): void {
  if (timer) return;
  const take = () => { takeSample().catch((e) => console.warn('[Health] Reading the server:', (e as Error).message)); };
  take();
  // CPU is measured between two readings: a second one soon, so there is a figure.
  setTimeout(take, 5_000).unref();
  timer = setInterval(take, EVERY_MS);
  timer.unref();
}

export function serverHealth(): ServerHealth {
  return {
    machine: machineKind(os.release(), !!process.env.KUBERNETES_SERVICE_HOST),
    cpus: os.cpus().length, backendMemoryLimit: limit, samples,
  };
}
