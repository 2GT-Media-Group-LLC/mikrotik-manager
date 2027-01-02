// Reading what Linux says about the machine and this container (#771).
//
// /proc isn't per container: CPU, memory and swap there are the whole
// machine's, other programs and MikroMan's database included (on Docker
// Desktop, its virtual machine's). The container's own share is in its cgroup.
// Everything here returns null for what it can't tell, never a guess.

export interface CpuTimes { busy: number; total: number }

/** /proc/stat: time all CPUs together spent working, and in all. */
export function parseProcStat(text: string): CpuTimes | null {
  const m = /^cpu\s+(.+)$/m.exec(text);
  if (!m) return null;
  // user nice system idle iowait irq softirq steal; guest time is in user already.
  const v = m[1].trim().split(/\s+/).slice(0, 8).map(Number);
  if (v.length < 4 || v.some((n) => !Number.isFinite(n))) return null;
  const total = v.reduce((a, b) => a + b, 0);
  return { busy: total - v[3] - (v[4] ?? 0), total };
}

/** Percent of all CPUs between two readings. */
export function cpuPercent(before: CpuTimes | null, now: CpuTimes | null): number | null {
  if (!before || !now || now.total <= before.total) return null;
  return Math.min(100, Math.max(0, ((now.busy - before.busy) / (now.total - before.total)) * 100));
}

export interface Amount { used: number; total: number }

/** /proc/meminfo: memory that isn't available to programs (file cache that can be dropped is), and swap. */
export function parseMeminfo(text: string): { memory: Amount | null; swap: Amount | null } {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(text);
    return m ? Number(m[1]) * 1024 : null;
  };
  const amount = (total: number | null, free: number | null): Amount | null =>
    total === null || free === null ? null : { used: Math.max(0, total - free), total };
  const memory = amount(kb('MemTotal'), kb('MemAvailable'));
  return { memory: memory?.total ? memory : null, swap: amount(kb('SwapTotal'), kb('SwapFree')) };
}

/** A number in a file of `key value` lines. */
export function keyed(text: string | null, key: string): number | null {
  const m = text === null ? null : new RegExp(`^${key} (\\d+)$`, 'm').exec(text);
  return m ? Number(m[1]) : null;
}

/** A file holding one number; "max" and anything else is null. */
export function single(text: string | null): number | null {
  return text !== null && /^\d+\s*$/.test(text) ? Number(text) : null;
}

/** Memory a container uses, as `docker stats` shows it: without file cache the kernel can drop at once. */
export function containerMemory(current: number | null, inactiveFile: number | null): number | null {
  if (current === null) return null;
  return inactiveFile !== null && inactiveFile < current ? current - inactiveFile : current;
}

/** What `/proc` describes: a server, a Kubernetes node, or the virtual machine Docker runs in on a desktop. */
export function machineKind(kernel: string, kubernetes: boolean): 'server' | 'node' | 'vm' {
  if (kubernetes) return 'node';
  return /linuxkit|orbstack|microsoft|wsl/i.test(kernel) ? 'vm' : 'server';
}
