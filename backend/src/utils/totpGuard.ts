/**
 * Second-factor codes, per account (GHSA-63v6-w7qf-349f).
 *
 * The code check was limited per source address only, so guesses spread over
 * many addresses were never slowed, and a code that had worked could be used
 * again within its window. Now each account gets a few wrong codes per quarter
 * hour, and a code that has signed someone in is refused after that.
 *
 * Kept on the account in Postgres. In Redis, both checks stepped aside
 * when it didn't answer: an outage lifted the lockout and let a used code in.
 */
import { query, queryOne } from '../config/database';

export const TOTP_MAX_FAILURES = 5;
const FAILURE_WINDOW_S = 15 * 60;
const PERIOD_S = 30;

/** True when the account has had too many wrong codes lately. */
export async function totpLockedOut(userId: number): Promise<boolean> {
  const r = await queryOne<{ locked: boolean }>(
    `SELECT (totp_failures >= $2 AND totp_failures_until > NOW()) AS locked FROM users WHERE id = $1`, [userId, TOTP_MAX_FAILURES]);
  return !!r?.locked;
}

/** One more wrong code; the count starts again once its quarter hour is over. */
export async function recordTotpFailure(userId: number): Promise<void> {
  await query(
    `UPDATE users SET
       totp_failures = CASE WHEN totp_failures_until IS NULL OR totp_failures_until <= NOW() THEN 1 ELSE totp_failures + 1 END,
       totp_failures_until = CASE WHEN totp_failures_until IS NULL OR totp_failures_until <= NOW()
                                  THEN NOW() + make_interval(secs => $2) ELSE totp_failures_until END
     WHERE id = $1`, [userId, FAILURE_WINDOW_S]);
}

/**
 * Claim the code's time step for this account, in one statement. False if a
 * code from that step, or a later one, already signed it in. `delta` is the
 * step offset otpauth matched.
 */
export async function claimTotpStep(userId: number, delta: number, now = Date.now()): Promise<boolean> {
  const step = Math.floor(now / 1000 / PERIOD_S) + delta;
  const r = await queryOne<{ id: number }>(
    `UPDATE users SET totp_last_step = $2, totp_failures = 0, totp_failures_until = NULL
      WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id`, [userId, step]);
  return !!r;
}
