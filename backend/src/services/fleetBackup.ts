/**
 * Backing up many devices: Backup all and the scheduled backups. The schedule
 * used to start every online device at the same moment and Backup all ran a
 * fixed 8 at once. On a small host, or where a RADIUS server checks each
 * login, that many SSH handshakes time each other out, although every device
 * backs up fine on its own.
 *
 * Both now share one limit (Settings, "Backups at Once"), so a scheduled run
 * and a Backup all in the same process don't add up. A device that timed out
 * is tried once more when the others are done and the load is lower.
 */
import { randomUUID } from 'crypto';
import { query } from '../config/database';
import { logSafe } from '../utils/logSafe';
import { settleWithConcurrency } from '../utils/concurrency';
import {
  BACKUP_CONCURRENCY_KEY, DEFAULT_BACKUP_CONCURRENCY, isBackupConcurrency, isTimeoutFailure,
} from '../utils/fleetBackup';

/** How many devices are backed up at once; the default when it can't be read. */
export async function backupConcurrency(): Promise<number> {
  const rows = await query<{ value: unknown }>(
    `SELECT value FROM app_settings WHERE key = $1`, [BACKUP_CONCURRENCY_KEY]
  ).catch(() => []);
  const v = rows[0]?.value;
  return isBackupConcurrency(v) ? v : DEFAULT_BACKUP_CONCURRENCY;
}

let active = 0;
const waiting: (() => void)[] = [];

/** Run `fn` once fewer than `limit` fleet backups are under way in this process. */
async function inSlot<T>(limit: number, fn: () => Promise<T>): Promise<T> {
  while (active >= limit) await new Promise<void>((wake) => { waiting.push(wake); });
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

export interface FleetBackupResult { id: number; name: string; ok: boolean; error?: string }

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Back up each device with `backup`, a few at a time. `onDone` is told of each
 * device once its outcome is final (after the second try, for one that gets it).
 */
export async function backupFleet<D extends { id: number; name: string }>(
  devices: D[],
  backup: (device: D) => Promise<unknown>,
  onDone: (result: FleetBackupResult) => void = () => {},
): Promise<FleetBackupResult[]> {
  const limit = await backupConcurrency();
  const results = new Map<number, FleetBackupResult>();
  const settle = (r: FleetBackupResult) => { results.set(r.id, r); onDone(r); };

  const again: D[] = [];
  await settleWithConcurrency(devices, limit, (d) => inSlot(limit, async () => {
    try {
      await backup(d);
      settle({ id: d.id, name: d.name, ok: true });
    } catch (e) {
      if (isTimeoutFailure(e)) again.push(d);
      else settle({ id: d.id, name: d.name, ok: false, error: messageOf(e) });
    }
  }));

  if (again.length) {
    console.log(`[Backup] ${again.length} of ${devices.length} device(s) timed out; trying them once more`);
    // Half as many at once: too many was probably why.
    const fewer = Math.max(1, Math.floor(limit / 2));
    await settleWithConcurrency(again, fewer, (d) => inSlot(limit, async () => {
      try {
        await backup(d);
        settle({ id: d.id, name: d.name, ok: true });
      } catch (e) {
        settle({ id: d.id, name: d.name, ok: false, error: `${messageOf(e)} (tried twice)` });
      }
    }));
  }
  return devices.map((d) => results.get(d.id)!);
}

/** A Backup all running in the background, as the dashboard follows it. */
export interface FleetBackupRun {
  run_id: string;
  total: number;
  done: number;
  running: boolean;
  /** Every device's outcome; empty until the run ends. */
  results: FleetBackupResult[];
  error?: string;
}

const RUN_KEPT_MS = 60 * 60_000;
const runs = new Map<string, { userId: number | undefined; run: FleetBackupRun }>();

/** Start a run without waiting for it. Its outcome is kept for an hour. */
export function startFleetBackup<D extends { id: number; name: string }>(
  devices: D[],
  backup: (device: D) => Promise<unknown>,
  userId: number | undefined,
): FleetBackupRun {
  const run: FleetBackupRun = { run_id: randomUUID(), total: devices.length, done: 0, running: true, results: [] };
  runs.set(run.run_id, { userId, run });
  void backupFleet(devices, backup, () => { run.done++; })
    .then((results) => { run.results = results; })
    .catch((e) => {
      console.error(`[Backup] Backup all stopped: ${logSafe(messageOf(e))}`);
      run.error = 'The backup of all devices stopped because of an error on the server.';
    })
    .finally(() => {
      run.running = false;
      setTimeout(() => runs.delete(run.run_id), RUN_KEPT_MS).unref();
    });
  return run;
}

/** A run, for the account that started it: it names devices others may not see. */
export function fleetBackupRun(runId: string, userId: number | undefined): FleetBackupRun | null {
  const found = runs.get(runId);
  return found && found.userId === userId ? found.run : null;
}
