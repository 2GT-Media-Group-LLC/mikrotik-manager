/**
 * Running a command on a device over SSH, with whichever credential works.
 *
 * Console syntax — `:put`, `:foreach`, `/interface print` — is not reachable over
 * the binary API, which has its own command tree. Anything that runs what an
 * operator would type has to go over SSH (#118).
 *
 * Credential choice is not a preference. RouterOS refuses password
 * authentication for a user once a key is bound to them, so a device with an
 * installed key can *only* be reached by that key. Password is the path for
 * devices without one (#110).
 */
import { Client as SSHClient } from 'ssh2';
import { previewContext } from '../utils/previewContext';
import { queryOne } from '../config/database';
import { decrypt } from '../utils/crypto';
import { preferredAuth, type KeyStatus } from '../utils/sshKeys';
import { sshHostCheck, explainSshError } from './sshHostCheck';
import { sshHostKeyFingerprint } from './identityPins';
import { sshRoute } from './jumpHosts';
import { readToEnd } from './sshOutput';

export interface SshExecDevice {
  id: number;
  name: string;
  ip_address: string;
  ssh_port?: number | null;
  ssh_username?: string | null;
  ssh_password_encrypted?: string | null;
  api_username?: string | null;
  api_password_encrypted?: string | null;
  /** Its route: the jump host it's reached through, or null for direct. */
  jump_host_id: number | null;
}

export interface SshExecResult {
  /** Combined stdout and stderr, as an operator would see at a console. */
  output: string;
  /** Which credential actually carried the session. */
  auth: 'key' | 'password';
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Resolve the credential for a device.
 *
 * A key is used only when it has been *proved* — a key that was generated or
 * pushed but never authenticated is not evidence the device will accept it.
 *
 * Exported because every SSH consumer must agree on this. The interactive
 * terminal used to resolve credentials itself, looked only at the stored
 * password, and so broke the moment a key was deployed and the password
 * retired — the exact workflow the key feature exists to enable (#133).
 */
export async function resolveAuth(device: SshExecDevice): Promise<{
  username: string;
  auth: { password: string } | { privateKey: string; passphrase?: string };
  kind: 'key' | 'password';
}> {
  const key = await queryOne<{
    private_key_encrypted: string; ssh_username: string | null; status: KeyStatus;
  }>(
    `SELECT private_key_encrypted, ssh_username, status FROM device_ssh_keys
      WHERE device_id = $1`,
    [device.id]
  );

  const encryptedPassword = device.ssh_password_encrypted || device.api_password_encrypted;
  const choice = preferredAuth(
    key?.status ?? null,
    !!key?.private_key_encrypted,
    !!encryptedPassword
  );

  if (choice === 'key' && key) {
    const username = key.ssh_username || device.ssh_username || device.api_username;
    if (!username) throw new Error('No SSH username available for key authentication');
    return { username, auth: { privateKey: decrypt(key.private_key_encrypted) }, kind: 'key' };
  }

  // A key brought by the user (#562), pasted on the device or from its
  // preset. Read here, not from the caller's row, which may not carry it.
  const own = await ownSshKey(device.id);
  if (own) {
    const username = device.ssh_username || device.api_username;
    if (!username) throw new Error('No SSH username configured');
    return { username, auth: own, kind: 'key' };
  }

  const username = device.ssh_username || device.api_username;
  if (!username) throw new Error('No SSH username configured');
  if (choice === 'none' || !encryptedPassword) throw new Error('No SSH credential configured');
  return { username, auth: { password: decrypt(encryptedPassword) }, kind: 'password' };
}

/** The device's own SSH key and passphrase (#562), decrypted; null when it has none. */
export async function ownSshKey(deviceId: number): Promise<{ privateKey: string; passphrase?: string } | null> {
  const row = await queryOne<{ ssh_private_key_encrypted: string | null; ssh_key_passphrase_encrypted: string | null }>(
    `SELECT ssh_private_key_encrypted, ssh_key_passphrase_encrypted FROM devices WHERE id = $1`, [deviceId]).catch(() => null);
  if (!row?.ssh_private_key_encrypted) return null;
  return {
    privateKey: decrypt(row.ssh_private_key_encrypted),
    ...(row.ssh_key_passphrase_encrypted ? { passphrase: decrypt(row.ssh_key_passphrase_encrypted) } : {}),
  };
}

/**
 * Run one command and return everything it printed.
 *
 * Errors are thrown, never swallowed. A command runner that reports success
 * because it discarded the failure is worse than one that does nothing — and a
 * quietly discarded error is exactly how a shipped feature spent a week doing
 * nothing at all.
 */
export async function runSshCommand(
  device: SshExecDevice,
  command: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  /** Sees the host key's fingerprint, e.g. to pin it while adding a device (#174). */
  opts: { onHostKey?: (fingerprint: string) => void } = {},
): Promise<SshExecResult> {
  // A preview (#255) only intercepts the RouterOS API; never run SSH under one.
  if (previewContext()) throw new Error('This change runs over SSH, so it can\'t be previewed');
  const { username, auth, kind } = await resolveAuth(device);
  const port = device.ssh_port ?? 22;
  // The time covers a jump host opening the connection too, so that its
  // reason when it can't (forwarding off on RouterOS, say) comes within it.
  const until = Date.now() + timeoutMs;
  const route = await sshRoute(device, port, timeoutMs);

  return new Promise<SshExecResult>((resolve, reject) => {
    const conn = new SSHClient();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { conn.end(); } catch { /* already closing */ }
      fn();
    };

    const timer = setTimeout(
      () => finish(() => reject(new Error(`Command timed out after ${timeoutMs}ms`))),
      Math.max(0, until - Date.now()),
    );

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) return finish(() => reject(err));
        // A reboot, say, takes the connection with it: whatever it printed is the answer.
        readToEnd(conn, stream, { cutOffIsFine: true })
          .then((output) => finish(() => resolve({ output: output.trim(), auth: kind })), (e) => finish(() => reject(e as Error)));
      });
    });
    conn.on('error', (err) => finish(() => reject(explainSshError(err, device.ip_address, port, device.jump_host_id))));

    conn.connect({
      host: device.ip_address,
      port,
      username,
      readyTimeout: Math.min(timeoutMs, 20_000),
      ...route,
      ...withHostKeyHook(sshHostCheck(device.ip_address, port, device.jump_host_id), opts.onHostKey),
      ...auth,
    });
  });
}

function withHostKeyHook(
  check: ReturnType<typeof sshHostCheck>,
  onHostKey?: (fingerprint: string) => void,
): ReturnType<typeof sshHostCheck> {
  if (!onHostKey) return check;
  return {
    hostVerifier: (key, verify) => {
      onHostKey(sshHostKeyFingerprint(key));
      check.hostVerifier(key, verify);
    },
  };
}

/**
 * Does RouterOS's output indicate the command failed?
 *
 * RouterOS reports most errors in the text rather than through an exit code, so
 * a command that "succeeded" and one that printed `syntax error` are
 * indistinguishable unless the output is read. Deliberately conservative: only
 * unambiguous markers count, because misreading ordinary output as failure would
 * halt a rollout that was working.
 */
export function looksLikeFailure(output: string): boolean {
  return output.split('\n').some((line) =>
    /^(syntax error|bad command name|expected end of command|no such item|failure:|input does not match any value)/i.test(line.trimStart()));
}
