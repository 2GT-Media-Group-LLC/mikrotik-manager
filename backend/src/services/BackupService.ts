import * as fs from 'fs';
import * as path from 'path';
import { Client as SSHClient } from 'ssh2';
import { query, queryOne } from '../config/database';
import { encrypt, decrypt } from '../utils/crypto';
import { exportPlan, type ExportPlan } from '../utils/backupExport';
import { apiExportSupported, DEFAULT_ESTIMATE } from './apiExport';
import type { DeviceRow } from './mikrotik/DeviceCollector';
import { randomBytes } from 'crypto';
import { PartialApplyRevertError } from './changeGuard/partialApply';
import { withSafeApply, type GuardDevice, type GuardOutcome } from './changeGuard/ChangeGuard';
import { resolveAuth, ownSshKey, type SshExecDevice } from './sshExec';
import { parseImportOutput, type ImportResult } from '../utils/importResult';
import { filterSections, wrapForSkip, extractSkips, supportsOnError, type RscSectionKey, type SkippedLine } from '../utils/rscRestore';
import { sshHostCheck, explainSshError } from './sshHostCheck';
import { deviceValues } from './pollSettings';
import { sshRoute } from './jumpHosts';
import { binaryBackupPassword, fetchBinaryBackup } from './binaryBackup';
import type { BackupFormat } from '../utils/pollOverrides';

const BACKUPS_DIR = process.env.BACKUPS_DIR || '/app/backups';

export interface BackupDevice {
  id: number;
  name: string;
  ip_address: string;
  ssh_port: number;
  ssh_username?: string;
  ssh_password_encrypted?: string;
  api_username: string;
  api_password_encrypted: string;
  /** The jump host it's reached through; null for direct. */
  jump_host_id: number | null;
}

/** No output for this long fails an export. */
const EXPORT_IDLE_MS = 60_000;
/** An export still running after this long fails anyway. */
const EXPORT_MAX_MS = 10 * 60_000;

/** Devices whose last API export (#392) worked, and until when to try it first. */
const apiFirstUntil = new Map<number, number>();
const API_FIRST_MS = 6 * 3_600_000;

/** True when SSH was refused because the device's host key isn't the one on record. */
export function isHostKeyRefusal(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 3 && e; i++) {
    if (/host denied|host key/i.test((e as Error).message ?? '')) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** True when the device refused the credentials at login (not a timeout or a later failure). */
export function isAuthRejection(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 3 && e; i++) {
    if ((e as { level?: string }).level === 'client-authentication') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export class BackupService {
  constructor() {
    // Ensure backups directory exists
    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }
  }

  /**
   * Run `/export compact` over SSH and return the raw .rsc text.
   *
   * Prefers a *verified* key over the stored password. Only verified, because a
   * key that has merely been generated or pushed is not evidence the device will
   * accept it — and a backup that fails on an unproven credential is worse than
   * one that succeeds on a working password (#110). If the key fails at connect
   * time we fall back rather than giving up, so introducing keys can never make
   * backups less reliable than they were without them.
   */
  async exportConfig(
    device: BackupDevice,
    opts: { includeSecrets?: boolean } = {}
  ): Promise<{ text: string; containsSecrets: boolean }> {
    const [ver] = await query<{ ros_version: string | null }>(
      `SELECT ros_version FROM devices WHERE id = $1`, [device.id]
    ).catch(() => []);
    const plan = exportPlan(ver?.ros_version, !!opts.includeSecrets);

    // SSH off or refusing (#392): the same export over the API, on RouterOS
    // 7.13+. A device where that worked tries the API first for a while, so
    // one whose SSH is filtered doesn't wait out an SSH timeout every time.
    let apiError: Error | undefined;
    if ((apiFirstUntil.get(device.id) ?? 0) > Date.now()) {
      try { return await this.apiExportFor(device, plan); } catch (e) {
        apiFirstUntil.delete(device.id);
        apiError = e as Error;
      }
    }
    try {
      return await this.sshExportConfig(device, plan);
    } catch (sshErr) {
      // A host key that doesn't match is a warning, not "SSH is off": never go round it.
      if (isHostKeyRefusal(sshErr)) throw sshErr;
      const sshMsg = (sshErr as Error).message;
      if (!apiExportSupported(ver?.ros_version)) {
        throw new Error(`${sshMsg} (backing up without SSH needs RouterOS 7.13 or later)`, { cause: sshErr });
      }
      if (!apiError) {
        try {
          const out = await this.apiExportFor(device, plan);
          apiFirstUntil.set(device.id, Date.now() + API_FIRST_MS);
          console.info(`[Backup] ${device.name}: SSH failed (${sshMsg}); exported over the API instead`);
          return out;
        } catch (e) { apiError = e as Error; }
      }
      throw new Error(`over SSH: ${sshMsg}; over the API: ${apiError.message}`, { cause: sshErr });
    }
  }

  /** The export over the API (#392), with the last backup's size as the estimate for the space check. */
  private async apiExportFor(device: BackupDevice, plan: ExportPlan): Promise<{ text: string; containsSecrets: boolean }> {
    // Loaded here: DeviceCollector imports this module.
    const { DeviceCollector } = await import('./mikrotik/DeviceCollector');
    const row = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [device.id]);
    if (!row) throw new Error('Device not found');
    const last = await queryOne<{ size_bytes: number | string | null }>(
      `SELECT size_bytes FROM backups WHERE device_id = $1 ORDER BY created_at DESC LIMIT 1`, [device.id]
    ).catch(() => null);
    const estimateBytes = Number(last?.size_bytes) > 0 ? Number(last?.size_bytes) : DEFAULT_ESTIMATE;
    const collector = new DeviceCollector(row);
    try {
      await collector.connect();
      const text = await collector.exportOverApi({ showSensitive: /show-sensitive/.test(plan.command), estimateBytes });
      return { text, containsSecrets: plan.containsSecrets };
    } finally {
      collector.disconnect();
    }
  }

  /** `/export` over SSH: the verified key first, then the password (#110). */
  private async sshExportConfig(device: BackupDevice, plan: ExportPlan): Promise<{ text: string; containsSecrets: boolean }> {
    const sshUser = device.ssh_username || device.api_username;
    const port = device.ssh_port || 22;
    const run = async (user: string, auth: { password: string } | { privateKey: string; passphrase?: string }) =>
      ({ text: await this.sshExport(device, port, user, auth, plan.command), containsSecrets: plan.containsSecrets });

    const key = await queryOne<{ private_key_encrypted: string; ssh_username: string | null }>(
      `SELECT private_key_encrypted, ssh_username FROM device_ssh_keys
        WHERE device_id = $1 AND status = 'verified'`,
      [device.id]
    ).catch(() => null);

    if (key) {
      try {
        return await run(key.ssh_username || sshUser, { privateKey: decrypt(key.private_key_encrypted) });
      } catch (e) {
        // Only a key the device refused is a reason to try the password. A
        // timeout or a failure during the export used to fall back too: the
        // password is refused once a key is installed, so the backup failed
        // with "login failure" on the device and the real reason was lost.
        if (!isAuthRejection(e)) throw e;
        console.warn(`[Backup] ${device.name}: the device refused the SSH key, trying the password: ${(e as Error).message}`);
        const sshPass = device.ssh_password_encrypted
          ? decrypt(device.ssh_password_encrypted)
          : decrypt(device.api_password_encrypted);
        try {
          return await run(sshUser, { password: sshPass });
        } catch (pwErr) {
          throw new Error(`the device refused the SSH key (${(e as Error).message}), and the password too (${(pwErr as Error).message})`, { cause: pwErr });
        }
      }
    }

    // A key the user brought (#562): password SSH is often off where one is
    // used, so the password is only tried when the device refuses the key.
    const own = await ownSshKey(device.id);
    if (own) {
      try {
        return await run(sshUser, own);
      } catch (e) {
        if (!isAuthRejection(e)) throw e;
        console.warn(`[Backup] ${device.name}: the device refused its SSH key, trying the password: ${(e as Error).message}`);
      }
    }

    const sshPass = device.ssh_password_encrypted
      ? decrypt(device.ssh_password_encrypted)
      : decrypt(device.api_password_encrypted);
    return run(sshUser, { password: sshPass });
  }

  /**
   * Whether a device's backups include passwords and keys: the global setting,
   * or its site's or its own override (#261).
   */
  async includeSecretsSetting(deviceId: number): Promise<boolean> {
    try {
      return (await deviceValues(deviceId)).backupIncludeSecrets;
    } catch {
      return false;
    }
  }

  /** A backup's text, decrypted when it was stored encrypted. */
  static readContent(row: { file_path: string; encrypted?: boolean | null }): string {
    const raw = fs.readFileSync(row.file_path, 'utf8');
    return row.encrypted ? decrypt(raw) : raw;
  }

  /** Persist already-fetched .rsc text as a backup file + DB row. Returns the backup id. */
  async createBackupFromContent(
    device: BackupDevice,
    content: string,
    notes?: string,
    type: string = 'manual',
    containsSecrets = false
  ): Promise<number> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${device.name.replace(/[^a-z0-9]/gi, '_')}_${timestamp}.rsc`;
    const filePath = path.join(BACKUPS_DIR, String(device.id), filename);

    // Ensure device backup directory exists
    const deviceDir = path.join(BACKUPS_DIR, String(device.id));
    if (!fs.existsSync(deviceDir)) {
      fs.mkdirSync(deviceDir, { recursive: true });
    }

    // Passwords and keys are never written in plain text (#172). The recorded
    // size is the readable size, which is what the UI shows.
    fs.writeFileSync(filePath, containsSecrets ? encrypt(content) : content, { encoding: 'utf8', mode: 0o600 });
    const size = Buffer.byteLength(content, 'utf8');

    const rows = await query<{ id: number }>(
      `INSERT INTO backups (device_id, filename, file_path, size_bytes, backup_type, notes, contains_secrets, encrypted)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
      [device.id, filename, filePath, size, type, notes || null, containsSecrets]
    );

    return rows[0].id;
  }

  /** The format a device's backups are made in (#641): global, then site, then device. */
  async formatSetting(deviceId: number): Promise<BackupFormat> {
    try {
      return (await deviceValues(deviceId)).backupFormat;
    } catch {
      return 'rsc';
    }
  }

  /**
   * Back a device up in the format its settings ask for. With both, each is
   * tried even when the other fails; a failure then says what was saved. Returns
   * the .rsc backup's id, or the binary one's when that's all there is.
   */
  async createBackup(device: BackupDevice, notes?: string, type: string = 'manual'): Promise<number> {
    const format = await this.formatSetting(device.id);
    const rsc = async () => {
      const { text, containsSecrets } = await this.exportConfig(device, { includeSecrets: await this.includeSecretsSetting(device.id) });
      return this.createBackupFromContent(device, text, notes, type, containsSecrets);
    };
    if (format === 'rsc') return rsc();
    if (format === 'binary') return this.createBinaryBackup(device, notes, type);

    const [r, b] = await Promise.allSettled([rsc(), this.createBinaryBackup(device, notes, type)]);
    if (r.status === 'fulfilled' && b.status === 'fulfilled') return r.value;
    const why = (x: PromiseSettledResult<number>) => x.status === 'rejected' ? (x.reason as Error)?.message : '';
    if (r.status === 'fulfilled') throw new Error(`the .rsc export was saved, but the binary backup failed: ${why(b)}`);
    if (b.status === 'fulfilled') throw new Error(`the binary backup was saved, but the .rsc export failed: ${why(r)}`);
    throw new Error(`the .rsc export failed: ${why(r)}; the binary backup failed: ${why(b)}`);
  }

  /**
   * A binary RouterOS backup (#641), saved with the binary backup password when
   * one is set. It holds the whole configuration, so it's always encrypted on
   * disk and admin-only, like an export with passwords and keys.
   */
  async createBinaryBackup(device: BackupDevice, notes?: string, type: string = 'manual'): Promise<number> {
    const password = await binaryBackupPassword();
    const data = await fetchBinaryBackup(device, password);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${device.name.replace(/[^a-z0-9]/gi, '_')}_${timestamp}.backup`;
    const deviceDir = path.join(BACKUPS_DIR, String(device.id));
    if (!fs.existsSync(deviceDir)) fs.mkdirSync(deviceDir, { recursive: true });
    const filePath = path.join(deviceDir, filename);
    // Base64 inside the usual encryption, so key rotation handles it like any other backup.
    fs.writeFileSync(filePath, encrypt(data.toString('base64')), { encoding: 'utf8', mode: 0o600 });
    const rows = await query<{ id: number }>(
      `INSERT INTO backups (device_id, filename, file_path, size_bytes, backup_type, notes,
                            contains_secrets, encrypted, format, password_protected)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,TRUE,'binary',$7) RETURNING id`,
      [device.id, filename, filePath, data.length, type, notes || null, !!password]
    );
    return rows[0].id;
  }

  /** A binary backup's bytes, decrypted. */
  static readBinary(row: { file_path: string }): Buffer {
    return Buffer.from(decrypt(fs.readFileSync(row.file_path, 'utf8')), 'base64');
  }

  /**
   * Replay a backup onto its device and report what really happened (P1-10).
   *
   * Runs under Change Guard, so an import that cuts the device off restores the
   * previous configuration by itself, and reads RouterOS's output, because
   * `/import` exits 0 whether or not it worked. Uses the device's SSH key when
   * one is deployed; the password alone fails once a key is installed.
   */
  /**
   * `sections`: restore only those parts of the export (#560). `skipExisting`:
   * run each command on its own, skipping what fails instead of stopping (#561).
   */
  async restoreBackup(backupId: number, opts: {
    userId?: number | null; sections?: RscSectionKey[]; skipExisting?: boolean;
    /** The caller may read a backup that holds passwords (an admin), so may see its commands in the result. */
    mayReadSecrets?: boolean;
  } = {}): Promise<RestoreOutcome> {
    const rows = await query<GuardDevice & SshExecDevice & BackupDevice & {
      file_path: string; encrypted: boolean; contains_secrets: boolean; backup_filename: string; backup_format: string; ros_version?: string | null;
    }>(
      `SELECT d.*, b.file_path, b.encrypted, b.contains_secrets, b.filename AS backup_filename, b.format AS backup_format
         FROM backups b JOIN devices d ON d.id = b.device_id
        WHERE b.id = $1`, [backupId]);
    const row = rows[0];
    if (!row) throw new Error('Backup not found');
    if (row.backup_format === 'binary') throw new Error(BINARY_NOT_RESTORABLE);

    let content = BackupService.readContent(row);
    if (opts.sections) content = filterSections(content, opts.sections);
    let wrapped: ReturnType<typeof wrapForSkip> | null = null;
    if (opts.skipExisting) {
      // What the device has now, exported the way the backup was: with its
      // passwords and keys only if the backup holds them.
      const current = await this.exportConfig(row, { includeSecrets: row.contains_secrets }).catch((e: Error) => {
        throw new Error(`Nothing was changed: the current configuration couldn't be read to compare with the backup (${e.message})`, { cause: e });
      });
      wrapped = wrapForSkip(content, supportsOnError(row.ros_version), current.text, row.contains_secrets && !opts.mayReadSecrets);
    }

    try {
      const outcome = await withSafeApply(
        row,
        {
          kind: 'backup.restore', summary: `Restore ${row.backup_filename}`, userId: opts.userId ?? null,
          // A full import is the riskiest write there is: with Change Guard on
          // it runs only with an armed revert, and the revert must outlast the
          // import's own 180 s SSH timeout plus the reachability check (a
          // shorter timer fired mid-import and was then "committed" over).
          // Turned off in Settings, it runs unprotected like any other change.
          requireProtection: true,
          requireProtectionOnlyWhenEnabled: true,
          minTimeoutSec: RESTORE_MIN_TIMEOUT_SEC,
        },
        async () => {
          const result = await this.sshImport(row, wrapped ? wrapped.script : content, wrapped?.commands);
          if (result.status !== 'applied') throw new ImportFailedError({ ...result, status: result.status });
          return result;
        }
      );
      if (outcome.autoReverting) return { status: 'reverting', guard: guardSummary(outcome) };
      const skipped = (outcome.result as ImportResult | undefined)?.skipped;
      return { status: 'applied', guard: guardSummary(outcome), ...(wrapped ? { skipped: skipped ?? [], commands: wrapped.commands.size } : {}) };
    } catch (err) {
      if (err instanceof PartialApplyRevertError && err.original instanceof ImportFailedError) {
        // The import stopped half-way and the guard left the revert armed.
        return {
          status: 'reverting',
          guard: {
            protected: true, confirmed: false, auto_reverting: true,
            unprotected_reason: null, revert_may_fire_at: err.revertAt.toISOString(),
          },
        };
      }
      if (err instanceof ImportFailedError) return { ...err.result, guard: null };
      throw err;
    }
  }

  async deleteBackup(backupId: number): Promise<void> {
    const rows = await query<{ file_path: string }>(
      `DELETE FROM backups WHERE id = $1 RETURNING file_path`,
      [backupId]
    );
    if (rows[0]?.file_path && fs.existsSync(rows[0].file_path)) {
      fs.unlinkSync(rows[0].file_path);
    }
  }

  getBackupFilePath(backupId: number, deviceId: number): string | null {
    const rows = fs.readdirSync(path.join(BACKUPS_DIR, String(deviceId))).filter(
      (f) => f.includes(String(backupId))
    );
    if (!rows.length) return null;
    return path.join(BACKUPS_DIR, String(deviceId), rows[0]);
  }

  private async sshExport(
    device: SshExecDevice,
    port: number,
    username: string,
    auth: { password: string } | { privateKey: string; passphrase?: string },
    command = '/export compact'
  ): Promise<string> {
    const host = device.ip_address;
    // A channel of its own each time: a fallback to the password is a second session.
    const route = await sshRoute(device, port);
    // Timed by silence, not by total length. A fixed 30 seconds failed
    // large configurations that were exporting fine: tens of thousands of
    // address-list entries take a while on a busy router. The export fails
    // only after EXPORT_IDLE_MS with no output, or EXPORT_MAX_MS overall.
    return new Promise((resolve, reject) => {
      const conn = new SSHClient();
      const chunks: Buffer[] = [];
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(idle);
        clearTimeout(overall);
        try { conn.end(); } catch { /* closing */ }
        reject(err);
      };
      let idle = setTimeout(() => fail(new Error('SSH connection timed out before the export started')), EXPORT_IDLE_MS);
      const overall = setTimeout(
        () => fail(new Error(`the export was still running after ${EXPORT_MAX_MS / 60_000} minutes`)), EXPORT_MAX_MS);
      const stillAlive = () => {
        clearTimeout(idle);
        idle = setTimeout(
          () => fail(new Error(`the export stopped sending data for ${EXPORT_IDLE_MS / 1000} seconds`)), EXPORT_IDLE_MS);
      };

      conn.on('ready', () => {
        stillAlive();
        conn.exec(command, (err, stream) => {
          if (err) return fail(err);

          stream.on('data', (data: Buffer) => {
            chunks.push(data);
            stillAlive();
          });

          stream.stderr.on('data', (data: Buffer) => {
            console.warn('SSH stderr:', data.toString());
          });

          stream.on('close', () => {
            if (settled) return;
            settled = true;
            clearTimeout(idle);
            clearTimeout(overall);
            conn.end();
            resolve(Buffer.concat(chunks).toString());
          });
        });
      });

      conn.on('error', (err) => fail(explainSshError(err, host, port, device.jump_host_id)));

      conn.connect({ host, port, username, ...route, ...sshHostCheck(host, port, device.jump_host_id), ...auth, readyTimeout: 10_000 });
    });
  }

  /**
   * Upload the script under a name of its own, run it, delete it, and return
   * RouterOS's verdict. A shared filename let two restores of one device import
   * each other's backups, and the file (which can hold secrets) was left behind.
   */
  /** `commands`: the restore was wrapped to skip failures (wrapForSkip); its reports are taken out of the output. */
  private async sshImport(device: SshExecDevice, content: string, commands?: Map<number, string>): Promise<ImportResult> {
    const { username, auth } = await resolveAuth(device);
    const remoteFile = `mtm-restore-${randomBytes(6).toString('hex')}.rsc`;
    const route = await sshRoute(device, device.ssh_port || 22);

    return new Promise((resolve, reject) => {
      const conn = new SSHClient();
      let settled = false;
      /**
       * Set once /import has been sent. A timeout or dropped connection after
       * that says nothing about how far RouterOS got, so the error is marked as
       * a possible partial apply and Change Guard keeps the revert armed even
       * though the API is still reachable.
       */
      let dispatched = false;
      const ambiguous = (e: Error): Error =>
        dispatched ? Object.assign(e, { partialApply: true }) : e;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try { conn.end(); } catch { /* closing */ }
        fn();
      };
      const timeout = setTimeout(() => finish(() => reject(ambiguous(new Error('SSH timeout during restore')))), 180_000);

      const exec = (cmd: string): Promise<string> => new Promise((res, rej) => {
        conn.exec(cmd, (err, stream) => {
          if (err) return rej(err);
          let out = '';
          stream.on('data', (d: Buffer) => { out += d.toString(); });
          stream.stderr.on('data', (d: Buffer) => { out += d.toString(); });
          stream.on('close', () => res(out));
          stream.on('error', rej);
        });
      });

      conn.on('ready', () => {
        conn.sftp((err, sftp) => {
          if (err) return finish(() => reject(err));
          const writeStream = sftp.createWriteStream(remoteFile);
          writeStream.on('error', (e: Error) => finish(() => reject(e)));
          writeStream.on('close', () => {
            void (async () => {
              try {
                dispatched = true;
                const output = await exec(`/import file-name=${remoteFile}`);
                await exec(`/file remove [find name="${remoteFile}"]`).catch(() => '');
                if (commands) {
                  const { rest, skipped } = extractSkips(output, commands);
                  finish(() => resolve({ ...parseImportOutput(rest, content), skipped }));
                } else {
                  finish(() => resolve(parseImportOutput(output, content)));
                }
              } catch (e) {
                finish(() => reject(ambiguous(e as Error)));
              }
            })();
          });
          writeStream.end(Buffer.from(content, 'utf8'));
        });
      });

      conn.on('error', (err) => finish(() => reject(ambiguous(explainSshError(err, device.ip_address, device.ssh_port || 22, device.jump_host_id) as Error))));
      conn.connect({
        host: device.ip_address, port: device.ssh_port || 22, username, ...route,
        ...sshHostCheck(device.ip_address, device.ssh_port || 22, device.jump_host_id), ...auth, readyTimeout: 10_000,
      });
    });
  }
}

/** Binary backups are loaded on the device by hand (#641); MTM restores .rsc only. */
export const BINARY_NOT_RESTORABLE =
  'MTM restores .rsc backups only. Download a binary backup and load it on its device with Files and System > Backup.';

/** The 180 s SSH import, plus the reachability check and a disarm. */
const RESTORE_MIN_TIMEOUT_SEC = 360;

export type RestoreOutcome =
  | { status: 'applied' | 'reverting'; guard: RestoreGuard; skipped?: SkippedLine[]; commands?: number }
  | (ImportResult & { status: 'nothing_applied' | 'partial'; guard: null });

interface RestoreGuard {
  protected: boolean;
  confirmed: boolean;
  auto_reverting: boolean;
  unprotected_reason: string | null;
  revert_may_fire_at: string | null;
}

function guardSummary(o: GuardOutcome<unknown>): RestoreGuard {
  return {
    protected: !o.unprotectedReason,
    confirmed: o.confirmed,
    auto_reverting: o.autoReverting,
    unprotected_reason: o.unprotectedReason ?? null,
    revert_may_fire_at: o.revertMayFireAt ?? null,
  };
}

/** The import ran but did not complete; carries RouterOS's verdict out of the guard. */
class ImportFailedError extends Error {
  /** A partial import leaves a mix of old and new: the guard must keep the revert armed. */
  get partialApply(): boolean { return this.result.status === 'partial'; }
  constructor(readonly result: ImportResult & { status: 'nothing_applied' | 'partial' }) {
    super(result.error || 'The import did not complete');
  }
}

/** A plain-language account of a restore, for the API response. */
export function describeRestore(r: RestoreOutcome): string {
  switch (r.status) {
    case 'applied': {
      const guard = r.guard.protected
        ? 'and the device was confirmed reachable afterwards'
        : `without auto-revert (${r.guard.unprotected_reason})`;
      if (r.skipped) {
        const n = r.skipped.length;
        const ran = (r.commands ?? 0) - n;
        return n === 0
          ? `Restored: all ${r.commands} commands ran, ${guard}.`
          : `Restored what could be: ${ran} of ${r.commands} commands ran, ${guard}. ${n} were skipped, `
            + 'most often because the object already exists (its current settings were kept); they are listed below.';
      }
      return r.guard.protected
        ? 'Restored: RouterOS ran the whole backup, and the device was confirmed reachable afterwards.'
        : `Restored: RouterOS ran the whole backup. It ran without auto-revert (${r.guard.unprotected_reason}).`;
    }
    case 'reverting':
      return 'The restore did not complete cleanly (it stopped responding or only partly applied), so the device is putting its previous configuration back. It should return shortly.';
    case 'partial':
      return `Partly restored. RouterOS ran ${r.appliedCommands} command${r.appliedCommands === 1 ? '' : 's'}, then stopped at line ${r.failedLine}: ${r.error}. ` +
        'The device now has a mix of the backup and its previous configuration.';
    default:
      return r.failedLine
        ? `Nothing was changed. RouterOS stopped at line ${r.failedLine}: ${r.error}. ` +
          'A backup replays its commands onto the running configuration, so it stops at the first object that already exists.'
        : `Nothing was changed: ${r.error || 'RouterOS did not confirm the import'}.`;
  }
}
