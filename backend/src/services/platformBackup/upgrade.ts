/**
 * A backup of MikroMan's own configuration before an update to a new minor
 * version (1.1 to 1.2, 1.2 to 1.3) changes the database, for whoever didn't
 * make one: there is no way back from the migrations without it.
 *
 * Configuration only. It takes well under a second, where the history can
 * take minutes, and Docker gives up on a container that isn't healthy within
 * about 100 seconds. It never stops the start: a full disk shouldn't leave
 * somebody without MikroMan. An admin is told either way (UpgradeNotice).
 *
 * Made with the old schema still in place, so nothing is written to the
 * database until the migrations have run (recordUpgradeBackup).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { query, queryOne } from '../../config/database';
import { decrypt } from '../../utils/crypto';
import { logSafe } from '../../utils/logSafe';
import { compareMtmVersions, parseMtmVersion } from '../../utils/mtmVersion';
import { envEncryptionKey, secretsDir } from '../../utils/secrets';
import { exportRecords } from './engine';
import { writeBackup, type BackupRecord } from './format';
import { FILE_PREFIX, LOCAL_DIR, ensureLocalDir } from './destinations';

const MIN_PASSPHRASE = 12;
/** Well inside the time Docker waits for the first healthy answer. */
const BUDGET_MS = 45_000;
/** A start that crashes and tries again uses the backup it already made. */
const REUSE_MS = 60 * 60_000;

/** Where the passphrase of a backup is: saved for the schedule, the ENCRYPTION_KEY variable, or a file MikroMan wrote. */
export type PassphraseFrom = 'saved' | 'encryption-key' | 'file';

export interface UpgradeBackup {
  /** The version the database is from: exact once one has recorded itself, else the first of its line. */
  from: string;
  to: string;
  ok: boolean;
  file?: string;
  size?: number;
  passphrase?: PassphraseFrom;
  error?: string;
}

export interface UpgradeNotice extends UpgradeBackup { backup_id: number | null; at: string }

const minor = (v: string) => { const p = parseMtmVersion(v); return p ? `${p.nums[0]}.${p.nums[1]}` : ''; };

/** Tables only this line's database has; before 1.2 no version was recorded. */
const FIRST_WITH: [table: string, version: string][] = [['client_macs_seen', '1.2.0-beta.8'], ['command_schedules', '1.1.0'], ['platform_backups', '1.0.0']];

/** The version that last ran on this database; null for a new install, or one from before 1.0. */
export async function databaseVersion(): Promise<string | null> {
  const recorded = await query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'platform_backup_settings' AND column_name = 'installed_version'`);
  if (recorded.length) {
    const v = (await queryOne<{ v: string | null }>(`SELECT installed_version AS v FROM platform_backup_settings WHERE id = 1`))?.v;
    if (v) return v;
  }
  const tables = new Set((await query<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'`)).map((r) => r.t));
  return FIRST_WITH.find(([t]) => tables.has(t))?.[1] ?? null;
}

/** Whether going from one version to another is worth a backup: a newer minor or major version. */
export const isUpgrade = (from: string, to: string) => minor(from) !== '' && minor(from) !== minor(to) && compareMtmVersions(from, to) < 0;

/** Easy to copy, and to read off a screen: 30 letters and digits (about 148 bits), without the ones that look alike. */
function newPassphrase(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const s = Array.from({ length: 30 }, () => chars[crypto.randomInt(chars.length)]).join('');
  return s.match(/.{5}/g)!.join('-');
}

const passphraseFile = (backup: string) => path.join(secretsDir(), 'upgrade-backups', `${path.basename(backup)}.passphrase.txt`);

function savePassphrase(backup: string, from: string, to: string, passphrase: string): void {
  const file = passphraseFile(backup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, [
    `MikroMan backed up its configuration before updating from ${minor(from)} to ${to}.`, '',
    `Backup:     ${path.join(LOCAL_DIR, backup)}`,
    `Passphrase: ${passphrase}`, '',
    `To go back: https://2gt-media-group-llc.github.io/mikrotik-manager/${minor(to)}/platform-backup/#going-back-after-an-update`, '',
  ].join('\n'), { mode: 0o600 });
}

/** The passphrase MikroMan made for a backup, from its file; null when it has none. */
export function readPassphrase(backup: string): string | null {
  try { return /^Passphrase: (\S+)$/m.exec(fs.readFileSync(passphraseFile(backup), 'utf8'))?.[1] ?? null; } catch { return null; }
}

export async function forgetPassphrase(backup: string): Promise<void> {
  await fs.promises.unlink(passphraseFile(backup)).catch(() => undefined);
}

/**
 * The saved passphrase, else the ENCRYPTION_KEY variable, else a new one. The
 * backup holds the encryption key: one set by hand is never written to disk by
 * MikroMan, so a file that opens the backup isn't either. Whoever set it has it.
 */
async function choosePassphrase(): Promise<{ from: PassphraseFrom; value: string }> {
  const saved = (await queryOne<{ p: string | null }>(`SELECT passphrase_encrypted AS p FROM platform_backup_settings WHERE id = 1`))?.p;
  if (saved) {
    try {
      const value = decrypt(saved);
      if (value.length >= MIN_PASSPHRASE) return { from: 'saved', value };
    } catch { /* under a key that is gone: make a new one */ }
  }
  const env = envEncryptionKey();
  return env && env.length >= MIN_PASSPHRASE ? { from: 'encryption-key', value: env } : { from: 'file', value: newPassphrase() };
}

async function* within(records: AsyncIterable<BackupRecord>, budgetMs: number): AsyncGenerator<BackupRecord> {
  const until = Date.now() + budgetMs;
  for await (const r of records) {
    if (Date.now() > until) throw new Error(`it took longer than ${Math.round(budgetMs / 1000)} seconds`);
    yield r;
  }
}

const nameEnd = (to: string) => `-config-before-${to.replace(/[^\w.-]/g, '')}.mtmbackup`;

/** Names the backup of an update that hasn't got through the migrations yet; gone once it has. */
const pendingFile = () => path.join(LOCAL_DIR, '.update-in-progress');

/** The backup made by a start a moment ago that didn't get through the migrations. */
async function madeAlready(to: string): Promise<string | null> {
  const name = path.basename((await fs.promises.readFile(pendingFile(), 'utf8').catch(() => '')).trim());
  if (!name.endsWith(nameEnd(to))) return null;
  const st = await fs.promises.stat(path.join(LOCAL_DIR, name)).catch(() => null);
  return st && Date.now() - st.mtimeMs < REUSE_MS ? name : null;
}

/** Before the migrations: back up when this start is an update to a new minor version. Null when it isn't. Never throws. */
export async function backupBeforeUpgrade(to: string, budgetMs = BUDGET_MS): Promise<UpgradeBackup | null> {
  let from: string | null;
  try { from = await databaseVersion(); } catch (err) {
    console.warn(`[upgrade] couldn't tell which version this database is from: ${logSafe((err as Error).message)}`);
    return null;
  }
  if (!from || !isUpgrade(from, to)) return null;

  let partial: string | null = null;
  let file = '';
  try {
    const pass = await choosePassphrase();
    const before = await madeAlready(to);
    if (before) {
      const kind: PassphraseFrom = readPassphrase(before) ? 'file' : pass.from;
      return { from, to, ok: true, file: before, size: (await fs.promises.stat(path.join(LOCAL_DIR, before))).size, passphrase: kind };
    }
    ensureLocalDir();
    file = `${FILE_PREFIX}${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')}${nameEnd(to)}`;
    // First, so there is never a backup nobody can open.
    if (pass.from === 'file') savePassphrase(file, from, to, pass.value);
    partial = path.join(LOCAL_DIR, `${file}.partial`);
    // Marked with the old version, or the old version would refuse to restore it.
    await writeBackup(partial, pass.value, { appVersion: from, contents: 'config' }, within(exportRecords('config', from), budgetMs));
    await fs.promises.rename(partial, path.join(LOCAL_DIR, file));
    await fs.promises.writeFile(pendingFile(), file).catch(() => undefined);
    const size = (await fs.promises.stat(path.join(LOCAL_DIR, file))).size;
    console.log(`[upgrade] updating from ${minor(from)} to ${logSafe(to)}: backed up the configuration first (${file}, ${(size / 1024).toFixed(0)} KB)`);
    return { from, to, ok: true, file, size, passphrase: pass.from };
  } catch (err) {
    if (partial) await fs.promises.unlink(partial).catch(() => undefined);
    if (file) await forgetPassphrase(file);
    const e = err as NodeJS.ErrnoException;
    const error = e.code === 'ENOSPC' ? 'the disk is full' : e.code === 'EACCES' || e.code === 'EROFS' ? `MikroMan can't write to ${e.path ?? LOCAL_DIR}` : e.message;
    console.error(`[upgrade] updating from ${minor(from)} to ${logSafe(to)} without a backup: ${logSafe(error)}`);
    return { from, to, ok: false, error };
  }
}

/** After the migrations: remember the version, list the backup, and leave a notice for an admin. */
export async function recordUpgradeBackup(version: string, b: UpgradeBackup | null): Promise<void> {
  await fs.promises.unlink(pendingFile()).catch(() => undefined);
  await query(`INSERT INTO platform_backup_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  if (b) {
    const row = b.file ? await queryOne<{ id: number }>(
      `INSERT INTO platform_backups (file_name, contents, trigger, status, size_bytes, app_version, finished_at)
       VALUES ($1, 'config', 'upgrade', 'success', $2, $3, NOW())
       ON CONFLICT (file_name) DO UPDATE SET size_bytes = EXCLUDED.size_bytes RETURNING id`, [b.file, b.size ?? null, b.from]) : null;
    const notice: UpgradeNotice = { ...b, backup_id: row?.id ?? null, at: new Date().toISOString() };
    await query(`UPDATE platform_backup_settings SET upgrade_notice = $1 WHERE id = 1`, [JSON.stringify(notice)]);
  }
  await query(`UPDATE platform_backup_settings SET installed_version = $1 WHERE id = 1 AND installed_version IS DISTINCT FROM $1`, [version]);
}

/** What to tell an admin about the last update; null once dismissed. */
export async function upgradeNotice(): Promise<UpgradeNotice | null> {
  return (await queryOne<{ n: UpgradeNotice | null }>(`SELECT upgrade_notice AS n FROM platform_backup_settings WHERE id = 1`))?.n ?? null;
}

export async function dismissUpgradeNotice(): Promise<void> {
  await query(`UPDATE platform_backup_settings SET upgrade_notice = NULL WHERE id = 1`);
}
