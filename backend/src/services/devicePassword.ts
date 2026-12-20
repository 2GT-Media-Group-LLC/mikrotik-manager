/**
 * Change the password of the RouterOS user the manager logs in as, on the
 * device and in the manager, in one step.
 *
 * Changing it by hand (Commands, then Change Login) was a trap: with Change
 * Guard on, the guard confirms the change on a new connection with the stored,
 * old password, fails, and the device restores the old configuration. This
 * runs its own, narrower safety net instead:
 *
 *   1. The new password is stored as pending before the device is touched, so
 *      a restart mid-change can still log in (recoverPendingPasswords).
 *   2. The device changes it on the manager's open session (`/password`).
 *   3. A new connection logs in with the new password.
 *   4. Only then is it saved as the device's login. If that login fails, the
 *      still-open session puts the old password back.
 *
 * RouterOS keeps sessions that are already open when a password changes, which
 * is what makes step 4's way back possible (checked on 7.25).
 */
import { query } from '../config/database';
import { encrypt, decrypt } from '../utils/crypto';
import { logSafe } from '../utils/logSafe';
import { safeConnectionError } from '../utils/safeClientError';
import { usesApiTls } from '../utils/apiTls';
import { RouterOSClient, RouterOSTrapError } from './mikrotik/RouterOSClient';
import { routeOf } from './jumpHosts';
import { previewContext } from '../utils/previewContext';
import { tryDeviceLock } from './changeGuard/deviceLock';
import { dropSessions } from './mikrotik/sessionPool';
import { devicePasswordProblem } from '../utils/devicePassword';

export interface DevicePasswordResult {
  id: number;
  name: string;
  ok: boolean;
  /** Why it wasn't changed. */
  error?: string;
  /** Worth knowing, changed or not. */
  notes?: string[];
}

interface DeviceRow {
  id: number; name: string; ip_address: string;
  api_port: number; api_tls: boolean | null; ssh_only: boolean;
  ssh_username: string | null; ssh_password_encrypted: string | null;
  api_username: string; api_password_encrypted: string;
  api_password_pending_encrypted: string | null;
  jump_host_id: number | null;
}

/** Devices changed at once. */
const CONCURRENCY = 4;
/** A login check with the new password gets this many tries: some devices take a moment. */
const VERIFY_TRIES = 3;
const VERIFY_GAP_MS = 2_000;

const COLS = `id, name, ip_address, api_port, api_tls, ssh_only, ssh_username, ssh_password_encrypted,
              api_username, api_password_encrypted, api_password_pending_encrypted, jump_host_id`;

export async function changeDevicePasswords(ids: number[], newPassword: string): Promise<DevicePasswordResult[]> {
  const rows = await query<DeviceRow>(`SELECT ${COLS} FROM devices WHERE id = ANY($1::int[]) ORDER BY name`, [ids]);
  const results: DevicePasswordResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const d = rows[next++];
      results.push(await changeOne(d, newPassword));
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

const client = (d: DeviceRow, password: string) =>
  new RouterOSClient(d.ip_address, d.api_port, d.api_username, password, 10_000, 30_000, usesApiTls(d), routeOf(d));

/** Log in with `password` and read something; true when that works. */
async function canLogIn(d: DeviceRow, password: string): Promise<boolean> {
  const c = client(d, password);
  try {
    await c.connect();
    await c.execute('/system/identity/print');
    return true;
  } catch {
    return false;
  } finally {
    c.disconnect();
  }
}

async function canLogInSoon(d: DeviceRow, password: string): Promise<boolean> {
  for (let i = 0; i < VERIFY_TRIES; i++) {
    if (await canLogIn(d, password)) return true;
    if (i < VERIFY_TRIES - 1) await new Promise((r) => setTimeout(r, VERIFY_GAP_MS));
  }
  return false;
}

/**
 * Set the logged-in user's password. `/password` works for any group that may
 * change its own password; `/user set` is the way for a full user on a build
 * where `/password` isn't offered over the API.
 */
async function setOwnPassword(c: RouterOSClient, user: string, from: string, to: string): Promise<void> {
  try {
    await c.execute('/password', { 'old-password': from, 'new-password': to, 'confirm-new-password': to });
  } catch (first) {
    const rows = await c.execute('/user/print', {}, [`?name=${user}`]).catch(() => []);
    const id = rows[0]?.['.id'];
    if (!id) throw first;
    await c.execute('/user/set', { '.id': id, password: to });
  }
}

/** The SSH login is this same RouterOS user, so it has the same password. */
function sshIsSameUser(d: DeviceRow): boolean {
  return !!d.ssh_password_encrypted && (!d.ssh_username || d.ssh_username === d.api_username);
}

async function changeOne(d: DeviceRow, newPassword: string): Promise<DevicePasswordResult> {
  const notes: string[] = [];
  const fail = (error: string): DevicePasswordResult => ({ id: d.id, name: d.name, ok: false, error, ...(notes.length ? { notes } : {}) });

  if (d.ssh_only) {
    return fail('This device was added over SSH only. Change the password in RouterOS, then use Change Login with the new one.');
  }
  let oldPassword: string;
  try { oldPassword = decrypt(d.api_password_encrypted); } catch { return fail("The stored password couldn't be read."); }
  const problem = devicePasswordProblem(newPassword, oldPassword);
  if (problem) return fail(problem);

  const preview = previewContext();
  const unlock = preview ? () => {} : await tryDeviceLock(d.id);
  if (!unlock) return fail('Another change to this device is in progress. Try again in a minute.');

  const c = client(d, oldPassword);
  try {
    try {
      await c.connect();
    } catch (err) {
      return fail(safeConnectionError('device password', err));
    }
    // Things the new password doesn't change, said up front.
    if (d.ssh_username && d.ssh_username !== d.api_username) {
      notes.push(`The SSH login (${d.ssh_username}) is a different user and keeps its password.`);
    }
    const keys = await c.execute('/user/ssh-keys/print', {}, [`?user=${d.api_username}`]).catch(() => []);
    if (keys.length > 0) notes.push(`${d.api_username} also has an SSH key on the device; logins with the key keep working.`);

    if (preview) {
      // Review changes: record the write and stop. Nothing is sent or saved.
      await setOwnPassword(c, d.api_username, oldPassword, newPassword);
      return { id: d.id, name: d.name, ok: true, ...(notes.length ? { notes } : {}) };
    }

    // 1. Pending first, so a restart from here on can still get in.
    await query(`UPDATE devices SET api_password_pending_encrypted = $2 WHERE id = $1`, [d.id, encrypt(newPassword)]);

    // 2. On the device. Only RouterOS saying no (a !trap) proves nothing
    // changed: a timeout or a dropped connection may have come after the
    // device took the new password, so then fresh logins decide.
    try {
      await setOwnPassword(c, d.api_username, oldPassword, newPassword);
    } catch (err) {
      const msg = (err as Error).message || 'unknown error';
      if (err instanceof RouterOSTrapError) {
        await clearPending(d.id);
        return fail(/permission/i.test(msg)
          ? `RouterOS refused: ${d.api_username} isn't allowed to change its password (${msg}).`
          : `RouterOS refused the new password: ${msg}`);
      }
      if (await canLogInSoon(d, newPassword)) {
        await saveAsLogin(d, newPassword, notes);
        notes.push(`The device didn't answer the change (${msg}), but logging in with the new password works, so it was saved.`);
        console.log(`[device-password] ${logSafe(d.name)}: reply lost, new password works; saved`);
        return { id: d.id, name: d.name, ok: true, notes };
      }
      if (await canLogIn(d, oldPassword)) {
        await clearPending(d.id);
        return fail(`The device didn't answer the change (${msg}), and the old password still works, so nothing changed.`);
      }
      // Neither logs in now: keep both, for recovery to settle.
      console.error(`[device-password] ${logSafe(d.name)}: change unanswered (${logSafe(msg)}); neither password logs in yet`);
      return fail(`The device didn't answer the change (${msg}), and neither password logs in right now. `
        + 'The manager keeps both and checks again every few minutes, keeping whichever works.');
    }

    // 3. A new login with it.
    if (!(await canLogInSoon(d, newPassword))) {
      // 4b. The way back, on the session that is still open.
      let restored = false;
      try {
        await setOwnPassword(c, d.api_username, newPassword, oldPassword);
        restored = await canLogInSoon(d, oldPassword);
      } catch { /* reported below */ }
      if (restored) {
        await clearPending(d.id);
        return fail('RouterOS took the new password, but logging in with it failed, so the old password was put back. Nothing changed.');
      }
      // Leave the pending password: recovery tries both.
      console.error(`[device-password] ${logSafe(d.name)}: new password set but unusable, old one not restored`);
      return fail('RouterOS took the new password, logging in with it failed, and putting the old one back failed too. '
        + 'The manager keeps both and checks again every few minutes. Check the device\'s users in Winbox or the console.');
    }

    // 4. Saved as the login. The SSH login too when it is the same user.
    await saveAsLogin(d, newPassword, notes);
    console.log(`[device-password] ${logSafe(d.name)}: password changed on the device and saved`);
    return { id: d.id, name: d.name, ok: true, ...(notes.length ? { notes } : {}) };
  } finally {
    c.disconnect();
    unlock();
  }
}

/** The new password, proven to log in, becomes the login (and the SSH login when it's the same user). */
async function saveAsLogin(d: DeviceRow, newPassword: string, notes: string[]): Promise<void> {
  const sameSsh = sshIsSameUser(d);
  await query(
    `UPDATE devices SET api_password_encrypted = $2, api_password_pending_encrypted = NULL,
            ssh_password_encrypted = CASE WHEN $3 THEN $2 ELSE ssh_password_encrypted END,
            updated_at = NOW()
      WHERE id = $1`,
    [d.id, encrypt(newPassword), sameSsh]);
  dropSessions(d.id);
  if (sameSsh) notes.push('The SSH login is the same user and was updated too.');
}

async function clearPending(id: number): Promise<void> {
  await query(`UPDATE devices SET api_password_pending_encrypted = NULL WHERE id = $1`, [id]).catch(() => {});
}

/**
 * After a restart, or a change whose outcome wasn't known: for each device
 * with a pending password, keep whichever of the two logs in. At startup and
 * every few minutes after (index.ts); a device with a change in progress
 * holds its lock and is left to that change.
 */
export async function recoverPendingPasswords(): Promise<void> {
  const rows = await query<DeviceRow>(
    `SELECT ${COLS} FROM devices WHERE api_password_pending_encrypted IS NOT NULL AND NOT ssh_only`).catch(() => []);
  for (const d of rows) {
    const unlock = await tryDeviceLock(d.id).catch(() => null);
    if (!unlock) continue;
    try {
      const pending = decrypt(d.api_password_pending_encrypted!);
      if (await canLogIn(d, decrypt(d.api_password_encrypted))) {
        await clearPending(d.id);
        continue;
      }
      if (await canLogIn(d, pending)) {
        await query(
          `UPDATE devices SET api_password_encrypted = api_password_pending_encrypted, api_password_pending_encrypted = NULL,
                  ssh_password_encrypted = CASE WHEN $2 THEN api_password_pending_encrypted ELSE ssh_password_encrypted END,
                  updated_at = NOW()
            WHERE id = $1`, [d.id, sshIsSameUser(d)]);
        dropSessions(d.id);
        console.log(`[device-password] ${logSafe(d.name)}: the new password works; saved it`);
      }
      // Neither: leave it for the next start, and the device shows as unreachable.
    } catch (err) {
      console.warn(`[device-password] ${logSafe(d.name)}: recovery check failed: ${logSafe((err as Error).message)}`);
    } finally {
      unlock();
    }
  }
}
