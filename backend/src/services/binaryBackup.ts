/**
 * RouterOS binary backups (#641): saved on the device with `/system backup
 * save`, copied off over SFTP, then removed from the device. Needs SSH; the
 * API can save a backup but can't read the file back.
 */
import { randomBytes } from 'crypto';
import { Client as SSHClient, type SFTPWrapper } from 'ssh2';
import { query, queryOne } from '../config/database';
import { encrypt, decrypt } from '../utils/crypto';
import { binarySaveCommand, binarySaveProblem, looksLikeBackup } from '../utils/binaryBackup';
import { resolveAuth, type SshExecDevice } from './sshExec';
import { sshHostCheck, explainSshError } from './sshHostCheck';
import { sshRoute } from './jumpHosts';

/** Saving and copying a backup still running after this long fails. */
const BINARY_TIMEOUT_MS = 120_000;
/** Larger than any router's backup; a file this big is something else. */
const MAX_BINARY_BYTES = 64 * 1024 * 1024;

/** The password binary backups are saved with, or null for none. */
export async function binaryBackupPassword(): Promise<string | null> {
  const row = await queryOne<{ password_encrypted: string | null }>(
    `SELECT password_encrypted FROM backup_binary_settings WHERE id = 1`).catch(() => null);
  return row?.password_encrypted ? decrypt(row.password_encrypted) : null;
}

/** Set the password, or clear it with null. */
export async function setBinaryBackupPassword(password: string | null): Promise<void> {
  await query(
    `INSERT INTO backup_binary_settings (id, password_encrypted, updated_at) VALUES (1, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET password_encrypted = $1, updated_at = NOW()`,
    [password ? encrypt(password) : null]);
}

/** Save a binary backup on the device and return its bytes. The device's copy is removed. */
export async function fetchBinaryBackup(device: SshExecDevice, password: string | null): Promise<Buffer> {
  const { username, auth } = await resolveAuth(device);
  const port = device.ssh_port || 22;
  const route = await sshRoute(device, port);
  const name = `mtm-binary-${randomBytes(6).toString('hex')}`;
  const file = `${name}.backup`;
  const command = binarySaveCommand(name, password);

  return new Promise((resolve, reject) => {
    const conn = new SSHClient();
    let settled = false;
    let saved = false;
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
    const finish = async (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // The file holds the whole configuration: never leave it on the device.
      if (saved) {
        await Promise.race([
          exec(`/file remove [find name="${file}"]`).catch(() => ''),
          new Promise((r) => setTimeout(r, 10_000)),
        ]);
      }
      try { conn.end(); } catch { /* closing */ }
      fn();
    };
    const timer = setTimeout(() => void finish(() => reject(new Error('the binary backup was still running after 2 minutes'))), BINARY_TIMEOUT_MS);

    conn.on('ready', () => {
      void (async () => {
        try {
          saved = true; // From here on, clean up whatever the save left.
          const out = await exec(command);
          const problem = binarySaveProblem(out);
          if (problem) throw new Error(`RouterOS refused to save the backup: ${problem}`);
          const data = await readWhenReady(conn, file);
          if (!looksLikeBackup(data)) throw new Error('the file the device saved is not a RouterOS backup');
          await finish(() => resolve(data));
        } catch (e) {
          await finish(() => reject(e));
        }
      })();
    });
    conn.on('error', (err) => void finish(() => reject(explainSshError(err, device.ip_address, port, device.jump_host_id))));
    conn.connect({
      host: device.ip_address, port, username, ...route,
      ...sshHostCheck(device.ip_address, port, device.jump_host_id), ...auth, readyTimeout: 10_000,
    });
  });
}

/** Read the file over SFTP, waiting a few seconds for RouterOS to finish writing it. */
function readWhenReady(conn: SSHClient, file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => {
      if (err) return reject(new Error(`SFTP isn't available on the device (${err.message})`, { cause: err }));
      void (async () => {
        try {
          let size = -1;
          for (let i = 0; i < 10; i++) {
            const now = await statSize(sftp, file);
            // Present and the same size twice running: written.
            if (now > 0 && now === size) break;
            size = now;
            await new Promise((r) => setTimeout(r, 500));
          }
          if (size <= 0) throw new Error('the device saved the backup, but the file never appeared');
          if (size > MAX_BINARY_BYTES) throw new Error('the backup file is larger than expected');
          resolve(await readAll(sftp, file));
        } catch (e) {
          reject(e as Error);
        } finally {
          sftp.end();
        }
      })();
    });
  });
}

function statSize(sftp: SFTPWrapper, file: string): Promise<number> {
  return new Promise((resolve) => sftp.stat(file, (err, st) => resolve(err ? -1 : st.size)));
}

function readAll(sftp: SFTPWrapper, file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = sftp.createReadStream(file);
    stream.on('data', (d: Buffer) => chunks.push(d));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    // Without an end first, the connection went away under it.
    stream.on('close', () => reject(new Error('the connection closed before the whole backup file was read')));
  });
}
