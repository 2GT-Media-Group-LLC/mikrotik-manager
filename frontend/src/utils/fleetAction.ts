import type { BackupAllRun, OpsActionResult } from '../services/api';

export interface FleetFailure { id?: number; name: string; error: string }

export interface FleetActionSummary {
  text: string;
  /** 'good' when every device worked, 'warn' when some did, 'bad' when none did, 'info' while it runs. */
  tone: 'good' | 'warn' | 'bad' | 'info';
  failures: FleetFailure[];
}

/**
 * What Backup all and Sync config say when they finish. The server reports
 * each device's error, but the dashboard used to show only the count, so
 * "Backed up 2/5 devices" left no way to tell which 3 failed or why (#392).
 */
export function fleetActionSummary(done: string, data: OpsActionResult): FleetActionSummary {
  const ok = data.results.filter((r) => r.ok).length;
  const failures = data.results
    .filter((r) => !r.ok)
    .map((r) => ({ id: r.id, name: r.name, error: r.error?.trim() || 'No reason given' }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const text = `${done} ${ok}/${data.total} device${data.total !== 1 ? 's' : ''}`;
  const tone = failures.length === 0 ? 'good' : ok > 0 ? 'warn' : 'bad';
  return { text, tone, failures };
}

const FOLLOW_MS = 2000;
/** Failed reads in a row before giving up: one dropped request isn't the end of the run. */
const FOLLOW_TRIES = 5;

/**
 * Follow a Backup all until it ends. It runs in the background because, a few
 * devices at a time, a large fleet takes longer than one request may.
 */
export async function followBackupRun(
  run: BackupAllRun,
  read: (runId: string) => Promise<BackupAllRun>,
  onProgress: (run: BackupAllRun) => void,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => { setTimeout(r, ms); }),
): Promise<BackupAllRun> {
  let now = run;
  let failed = 0;
  while (now.running) {
    onProgress(now);
    await pause(FOLLOW_MS);
    try {
      now = await read(run.run_id);
      failed = 0;
    } catch (e) {
      // 404: the server restarted and no longer knows the run.
      if ((e as { response?: { status?: number } })?.response?.status === 404 || ++failed >= FOLLOW_TRIES) throw e;
    }
  }
  if (now.error) throw new Error(now.error);
  return now;
}
