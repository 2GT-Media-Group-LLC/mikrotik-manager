// The disk MikroMan keeps its data on (#771): how full it is, and whether the
// two tables that can fill it (sessions and traffic destinations, both from
// NetFlow) should stop growing. A full disk stops Postgres, and everything
// with it, so recording pauses before that and starts again once there's room.

import { existsSync } from 'fs';
import { statfs } from 'fs/promises';

/** In the standard install this volume is on the same disk as the database's. */
const DATA_DIR = '/app/data';
const CACHE_MS = 30_000;
const GB = 1024 ** 3;

export interface DiskSpace {
  total: number;
  free: number;
  usedPercent: number;
}

/** Recording pauses below this much free space: 5% of the disk, but never under 2 GB or over 10 GB. */
export function pauseBelow(total: number): number {
  return Math.min(Math.max(total * 0.05, 2 * GB), 10 * GB);
}

/** Paused stays paused until there is half as much again, so it doesn't switch on and off at the line. */
export function shouldPause(disk: DiskSpace, pausedNow: boolean): boolean {
  const line = pauseBelow(disk.total);
  return disk.free < (pausedNow ? line * 1.5 : line);
}

let cached: { at: number; disk: DiskSpace | null } | null = null;
let paused = false;

/** Null when the disk can't be read. */
export async function diskSpace(now = Date.now()): Promise<DiskSpace | null> {
  if (cached && now - cached.at < CACHE_MS) return cached.disk;
  let disk: DiskSpace | null = null;
  try {
    const s = await statfs(existsSync(DATA_DIR) ? DATA_DIR : process.cwd());
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    // As df counts it: blocks kept back for root are neither used nor free.
    const used = (s.blocks - s.bfree) * s.bsize;
    if (total > 0) disk = { total, free, usedPercent: Math.ceil((used / (used + free || 1)) * 100) };
  } catch { /* can't tell: nothing is paused on a guess */ }
  cached = { at: now, disk };
  return disk;
}

/** True while sessions and traffic destinations aren't recorded, for want of space. */
export async function recordingPaused(): Promise<boolean> {
  const disk = await diskSpace();
  const next = disk ? shouldPause(disk, paused) : false;
  if (next !== paused) {
    paused = next;
    console.warn(next
      ? `[NetFlow] The disk is nearly full (${(disk!.free / GB).toFixed(1)} GB free): sessions and traffic destinations are not recorded until there is more room`
      : '[NetFlow] There is room on the disk again: sessions and traffic destinations are recorded');
  }
  return next;
}
