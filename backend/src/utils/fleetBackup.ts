/** How many devices Backup all and the scheduled backups back up at once. */
export const BACKUP_CONCURRENCY_KEY = 'backup_concurrency';
export const DEFAULT_BACKUP_CONCURRENCY = 4;
export const MAX_BACKUP_CONCURRENCY = 20;

export function isBackupConcurrency(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_BACKUP_CONCURRENCY;
}

/**
 * Whether a backup failed because something didn't answer in time, which may
 * go better with less going on: an SSH or API login that timed out, or a
 * RADIUS server that did. A refused login or host key isn't tried again, nor
 * is an export that ran for its full 10 minutes.
 */
export function isTimeoutFailure(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    const { message = '', code } = e as { message?: string; code?: string };
    if (/host denied|host key|still running after/i.test(message)) return false;
    if (code === 'ETIMEDOUT' || code === 'ECONNRESET') return true;
    if (/timed out|timeout|ETIMEDOUT|ECONNRESET|connection lost before handshake/i.test(message)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
