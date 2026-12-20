import { createHash } from 'crypto';
import { Router, Response } from 'express';
import { revokeSessionToken, forgetSessionAccount } from '../utils/sessionState';
import bcrypt from 'bcryptjs';
import * as OTPAuth from 'otpauth';
import * as qrcode from 'qrcode';
import { query, queryOne } from '../config/database';
import { signRawToken, verifyRawToken, requireAuth } from '../middleware/auth';
import { getSecretsInfo, encryptionKeyMissing } from '../utils/secrets';
import { loginRateLimit, rateLimitRedis } from '../middleware/rateLimitRedis';
import { validatePassword } from '../utils/passwordPolicy';
import { sessionResponse } from '../utils/sessionResponse';
import { passwordLoginEnabled } from '../utils/passwordLogin';
import { totpLockedOut, recordTotpFailure, claimTotpStep } from '../utils/totpGuard';

const router = Router();

/**
 * What a password-accepted, code-pending login is bound to: the
 * account's session version, which a password change or "end all sessions"
 * raises, and a fingerprint of its 2FA secret, which a new enrollment changes.
 */
async function pendingLoginBinding(userId: number): Promise<{ sv: number; tf: string }> {
  const r = await queryOne<{ session_version: number | null; totp_secret: string | null }>(
    `SELECT session_version, totp_secret FROM users WHERE id = $1`, [userId]);
  const tf = createHash('sha256').update(r?.totp_secret ?? '').digest('base64url').slice(0, 16);
  return { sv: r?.session_version ?? 0, tf };
}

/**
 * Steps that check the account's password or a 2FA code inside a session:
 * a few per quarter hour per account. Only the general per-address limit
 * applied, so a stolen session could keep guessing the password.
 */
const credentialRecheck = rateLimitRedis({ windowSec: 15 * 60, max: 10, keyPrefix: 'credential-recheck' });

router.get(
  '/security-status',
  requireAuth,
  rateLimitRedis({ windowSec: 60, max: 10, keyPrefix: 'security-status', allMethods: true }),
  async (req, res) => {
    const warnings: string[] = [];

    // Secrets self-heal to strong auto-generated values, so the only remaining
    // risk is an auto-generated secret that couldn't be persisted (it would
    // churn on restart) — surface that rather than "default".
    const secrets = getSecretsInfo();
    if (secrets.ephemeral) {
      warnings.push('secrets_not_persisted');
    }
    // Stored credentials no known key decrypts: the key was lost (P2-29).
    if (encryptionKeyMissing()) warnings.push('encryption_key_missing');

    // Only admins are told the admin account still has its default password:
    // to anyone else it's the way in.
    const adminUser = req.user?.role === 'admin' ? await queryOne<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE username = 'admin' LIMIT 1`
    ) : null;
    if (adminUser && (await bcrypt.compare('admin', adminUser.password_hash))) {
      warnings.push('admin_password_default');
    }

    return res.json({ warnings });
  }
);

/**
 * A session for a user who has passed every login step. An account still on the
 * default password gets a session that can only change it (see requireAuth).
 */
// GET /api/auth/login-hints — public. Whether the login page should still show
// the default admin/admin credentials: only until that password is changed.
router.get('/login-hints', async (_req, res) => {
  const row = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM users WHERE username = 'admin' AND must_change_password = TRUE`
  ).catch(() => null);
  // password_login: false hides the username/password form for SSO-only
  // installs (#226).
  return res.json({ default_credentials: parseInt(row?.n ?? '0', 10) > 0, password_login: await passwordLoginEnabled() });
});

/** Refuse a password-based action while password sign-in is off (#226). */
async function refuseIfPasswordLoginOff(res: Response): Promise<boolean> {
  if (await passwordLoginEnabled()) return false;
  res.status(403).json({ error: 'Password sign-in is turned off on this server. Sign in with SSO.' });
  return true;
}

// lgtm[js/missing-rate-limiting] - loginRateLimit() middleware handles per-IP rate limiting
router.post('/login', loginRateLimit(), async (req, res) => {
  if (await refuseIfPasswordLoginOff(res)) return;
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const user = await queryOne<{
    id: number;
    username: string;
    password_hash: string;
    role: string;
    totp_enabled: boolean;
    must_change_password: boolean;
  }>(`SELECT id, username, password_hash, role, totp_enabled, must_change_password, session_version FROM users WHERE username = $1`, [username]);

  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  if (user.totp_enabled) {
    // Bound to the account as it is now: a password reset, ended
    // sessions or a new 2FA enrollment in the next five minutes voids it.
    const totpToken = signRawToken({ userId: user.id, partial: true, ...(await pendingLoginBinding(user.id)) }, { expiresIn: '5m' });
    return res.json({ requires_totp: true, totp_token: totpToken });
  }

  return res.json(await sessionResponse(user));
});

// Exchange partial TOTP token + code for a full session token
router.post('/totp/verify', rateLimitRedis({ windowSec: 60, max: 5, keyPrefix: 'totp-verify', allMethods: true }), async (req, res) => {
  if (await refuseIfPasswordLoginOff(res)) return;
  const { totp_token, code } = req.body as { totp_token?: string; code?: string };
  if (!totp_token || !code) {
    return res.status(400).json({ error: 'totp_token and code are required' });
  }
  let payload: { userId: number; partial: boolean; sv?: unknown; tf?: unknown };
  try {
    payload = verifyRawToken<{ userId: number; partial: boolean; sv?: unknown; tf?: unknown }>(totp_token);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired TOTP token' });
  }
  if (!payload.partial) {
    return res.status(401).json({ error: 'Invalid token type' });
  }
  // The password step must still stand for the account as it is now.
  const binding = await pendingLoginBinding(payload.userId);
  if (typeof payload.sv !== 'number' || payload.sv !== binding.sv || payload.tf !== binding.tf) {
    return res.status(401).json({ error: 'Your sign-in expired. Sign in again.' });
  }

  const user = await queryOne<{ id: number; username: string; role: string; totp_secret: string | null; totp_enabled: boolean; must_change_password: boolean }>(
    `SELECT id, username, role, totp_secret, totp_enabled, must_change_password, session_version FROM users WHERE id = $1`,
    [payload.userId]
  );
  if (!user || !user.totp_enabled || !user.totp_secret) {
    return res.status(401).json({ error: 'TOTP not configured' });
  }

  // Per account as well as per address, and each code once (GHSA-63v6-w7qf-349f).
  if (await totpLockedOut(user.id)) {
    return res.status(429).json({ error: 'Too many wrong codes. Wait 15 minutes, then sign in again.' });
  }
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(user.totp_secret), digits: 6, period: 30 });
  const delta = totp.validate({ token: code.replace(/\s/g, ''), window: 1 });
  if (delta === null) {
    await recordTotpFailure(user.id);
    return res.status(401).json({ error: 'Invalid TOTP code' });
  }
  if (!(await claimTotpStep(user.id, delta))) {
    return res.status(401).json({ error: 'That code has already been used. Wait for the next one.' });
  }

  return res.json(await sessionResponse(user));
});

// Generate a new TOTP secret + QR code for the current user (does not enable yet).
// Requires the current password so a hijacked session can't enroll 2FA and lock
// the legitimate user out.
router.post('/totp/setup', requireAuth, credentialRecheck, async (req, res) => {
  if (await refuseIfPasswordLoginOff(res)) return;
  const { password } = req.body as { password?: string };
  if (!password) return res.status(400).json({ error: 'Current password is required to set up 2FA' });

  const account = await queryOne<{ password_hash: string | null }>(
    `SELECT password_hash FROM users WHERE id = $1`,
    [req.user!.userId]
  );
  if (!account?.password_hash) {
    return res.status(400).json({ error: 'This account has no local password (SSO). Set a password before enabling 2FA.' });
  }
  if (!(await bcrypt.compare(password, account.password_hash))) {
    return res.status(400).json({ error: 'Incorrect password', code: 'credential_rejected' });
  }

  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer: 'MikroTik Manager',
    label: req.user!.username,
    secret,
    digits: 6,
    period: 30,
  });
  const uri = totp.toString();
  const qrDataUrl = await qrcode.toDataURL(uri);
  // Held as pending until a code from it is confirmed (outside review S1).
  // Writing it over totp_secret replaced a working authenticator the moment
  // setup was started, so an abandoned re-setup locked the user out.
  await query(`UPDATE users SET totp_pending_secret = $1 WHERE id = $2`, [secret.base32, req.user!.userId]);
  return res.json({ secret: secret.base32, uri, qr: qrDataUrl });
});

// Credential re-checks inside a signed-in session answer 400, not 401: the
// client treats 401 as "session over" and signed the user out over a typo
// (outside review U8).

// Confirm the TOTP setup by validating a code — enables TOTP
router.post('/totp/confirm', requireAuth, credentialRecheck, async (req, res) => {
  if (await refuseIfPasswordLoginOff(res)) return;
  const { code } = req.body as { code?: string };
  if (!code) return res.status(400).json({ error: 'code is required' });

  const user = await queryOne<{ totp_pending_secret: string | null }>(
    `SELECT totp_pending_secret FROM users WHERE id = $1`,
    [req.user!.userId]
  );
  if (!user?.totp_pending_secret) return res.status(400).json({ error: 'Run /totp/setup first' });

  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(user.totp_pending_secret), digits: 6, period: 30 });
  const delta = totp.validate({ token: code.replace(/\s/g, ''), window: 1 });
  if (delta === null) return res.status(400).json({ error: 'Invalid code', code: 'credential_rejected' });

  // Only now does the new authenticator replace the old one.
  await query(
    `UPDATE users SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled = true WHERE id = $1`,
    [req.user!.userId]);
  return res.json({ ok: true });
});

// Disable TOTP — requires password confirmation
router.post('/totp/disable', requireAuth, credentialRecheck, async (req, res) => {
  if (await refuseIfPasswordLoginOff(res)) return;
  const { password } = req.body as { password?: string };
  if (!password) return res.status(400).json({ error: 'password is required' });

  const user = await queryOne<{ password_hash: string }>(
    `SELECT password_hash FROM users WHERE id = $1`,
    [req.user!.userId]
  );
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(400).json({ error: 'Incorrect password', code: 'credential_rejected' });
  }

  await query(`UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_pending_secret = NULL WHERE id = $1`, [req.user!.userId]);
  return res.json({ ok: true });
});

// Return current TOTP status for the authenticated user
router.get('/totp/status', requireAuth, async (req, res) => {
  const user = await queryOne<{ totp_enabled: boolean }>(
    `SELECT totp_enabled FROM users WHERE id = $1`,
    [req.user!.userId]
  );
  return res.json({ totp_enabled: user?.totp_enabled ?? false });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Ends this session on the server too; before, only the browser's copy was
// discarded and the token kept working for the rest of its 24 hours (P2-1).
router.post('/logout', requireAuth, async (req, res) => {
  try {
    await revokeSessionToken(req.user!);
  } catch {
    // Never "logged out" when the token would still work.
    return res.status(503).json({ error: 'The server couldn\'t end this session just now. Try again.' });
  }
  res.json({ message: 'Logged out' });
});

router.put('/password', requireAuth, credentialRecheck, async (req, res) => {
  if (await refuseIfPasswordLoginOff(res)) return;
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current and new password required' });
  }
  const pwError = validatePassword(newPassword);
  if (pwError) {
    return res.status(400).json({ error: pwError });
  }

  const user = await queryOne<{ id: number; password_hash: string }>(
    `SELECT id, password_hash FROM users WHERE id = $1`,
    [req.user!.userId]
  );

  if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
    return res.status(400).json({ error: 'Current password is incorrect', code: 'credential_rejected' });
  }
  if (newPassword === currentPassword) {
    return res.status(400).json({ error: 'The new password must be different from the current one' });
  }

  const hash = await bcrypt.hash(newPassword, 12);
  // Changing the password ends every other session on the account, including
  // one someone else may have started with the old password (P2-1). This
  // request gets a fresh session under the new version.
  const updated = await queryOne<{ id: number; username: string; role: string; must_change_password: boolean; session_version: number }>(
    `UPDATE users SET password_hash = $1, must_change_password = FALSE, session_version = session_version + 1 WHERE id = $2
     RETURNING id, username, role, must_change_password, session_version`,
    [hash, req.user!.userId]
  );
  forgetSessionAccount(req.user!.userId);
  return res.json({ message: 'Password updated', ...(updated ? await sessionResponse(updated) : {}) });
});

export default router;
