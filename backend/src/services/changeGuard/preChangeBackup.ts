/**
 * A listed backup of the device before each Change Guard change (#515, from
 * David Coulson's design).
 *
 * Change Guard's own restore point lives on the device and is deleted once the
 * change is confirmed, so a confirmed change that later turns out to be wrong
 * had nothing to go back to but the last scheduled backup, which can be hours
 * old. This one stays in the Backups list and restores like any other.
 *
 * Best effort: a device without SSH or API export access, or an export slower
 * than the budget, never blocks the change.
 */
import { query, queryOne } from '../../config/database';
import { previewContext } from '../../utils/previewContext';
import { logSafe } from '../../utils/logSafe';

export const PRE_CHANGE_TYPE = 'pre-change';
/** A restorable backup this recent already covers the device. */
export const FRESH_MINUTES = 10;
/**
 * How long the change waits for the export. Most guarded calls from the UI
 * give up after 30 seconds, and the change itself still has to run after
 * this, so a slow export is dropped rather than waited for.
 */
export const BUDGET_MS = 20_000;
/** Pre-change backups kept per device; older ones are deleted as new ones are saved. */
export const KEEP_PER_DEVICE = 20;

/** Changes that are a restore themselves, or take their own backup first. */
export function skipKind(kind: string): boolean {
  return kind.startsWith('backup.') || kind.startsWith('firmware');
}

export type PreChangeResult = 'saved' | 'skipped' | 'failed';

/** Save a pre-change backup of the device, unless one isn't wanted or needed. Never throws. */
export async function backupBeforeChange(
  deviceId: number,
  meta: { kind: string; summary: string },
  opts: { budgetMs?: number } = {},
): Promise<PreChangeResult> {
  try {
    // "Review changes" records the writes without making them: nothing to back up.
    if (previewContext() || skipKind(meta.kind)) return 'skipped';

    const flag = await queryOne<{ value: unknown }>(
      `SELECT value FROM app_settings WHERE key = 'change_guard_pre_backup'`
    ).catch(() => null);
    if (flag?.value === false) return 'skipped';

    // Only an .rsc counts: a binary backup can't be restored from the Backups page.
    const recent = await queryOne<{ id: number }>(
      `SELECT id FROM backups
        WHERE device_id = $1 AND format = 'rsc'
          AND created_at > NOW() - make_interval(mins => $2)
        LIMIT 1`,
      [deviceId, FRESH_MINUTES]
    );
    if (recent) return 'skipped';

    const device = await queryOne<{
      id: number; name: string; ip_address: string; ssh_port: number;
      ssh_username: string; ssh_password_encrypted: string;
      api_username: string; api_password_encrypted: string; jump_host_id: number | null;
    }>(
      `SELECT id, name, ip_address, ssh_port, ssh_username, ssh_password_encrypted,
              api_username, api_password_encrypted, jump_host_id
         FROM devices WHERE id = $1`,
      [deviceId]
    );
    if (!device) return 'skipped';

    // Loaded here: BackupService imports ChangeGuard.
    const { BackupService } = await import('../BackupService');
    const svc = new BackupService();
    const budgetMs = opts.budgetMs ?? BUDGET_MS;
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const save = (async () => {
      const { text, containsSecrets } = await svc.exportConfig(
        device, { includeSecrets: await svc.includeSecretsSetting(device.id) });
      // Past the budget the change is already running, and an export taken
      // during it would be a misleading "before" picture.
      if (expired) return;
      await svc.createBackupFromContent(
        device, text, `Before change: ${meta.summary}`.slice(0, 500), PRE_CHANGE_TYPE, containsSecrets);
    })();
    save.catch(() => { /* reported below, or too late to matter */ });
    await Promise.race([
      save,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error(`the export took longer than ${Math.round(budgetMs / 1000)} seconds`));
        }, budgetMs);
      }),
    ]).finally(() => clearTimeout(timer));

    await prune(svc, deviceId);
    return 'saved';
  } catch (err) {
    console.warn(`[ChangeGuard] No pre-change backup of device ${deviceId} (${logSafe(meta.kind)}): ${logSafe((err as Error).message)}`);
    return 'failed';
  }
}

/** Delete the device's pre-change backups beyond the newest KEEP_PER_DEVICE. */
async function prune(svc: { deleteBackup(id: number): Promise<void> }, deviceId: number): Promise<void> {
  try {
    const old = await query<{ id: number }>(
      `SELECT id FROM backups
        WHERE device_id = $1 AND backup_type = $2
        ORDER BY created_at DESC, id DESC
        OFFSET $3`,
      [deviceId, PRE_CHANGE_TYPE, KEEP_PER_DEVICE]
    );
    for (const { id } of old) await svc.deleteBackup(id);
  } catch (err) {
    console.warn(`[ChangeGuard] Could not prune pre-change backups of device ${deviceId}: ${logSafe((err as Error).message)}`);
  }
}
