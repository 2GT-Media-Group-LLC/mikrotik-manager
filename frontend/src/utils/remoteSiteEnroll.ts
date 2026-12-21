/**
 * How long a remote site may wait for its first handshake (#567): the
 * remote_site_enroll_minutes setting. The server refuses the same values
 * (backend/src/utils/remoteSiteEnroll.ts).
 */
import { apiErrorMessage } from './apiError';

export const ENROLL_MINUTES_KEY = 'remote_site_enroll_minutes';
export const DEFAULT_ENROLL_MINUTES = 30;

const valid = (n: number) => n === 0 || (Number.isInteger(n) && n >= 5 && n <= 1440);

/** Why what was typed can't be saved; null when it can. */
export function enrollMinutesError(text: string): string | null {
  const t = text.trim();
  return /^(0|[1-9]\d*)$/.test(t) && valid(Number(t)) ? null : 'Enter 0 (never expire) or a whole number of minutes from 5 to 1440.';
}

/**
 * What the settings card shows once a save of `sent` settled, `draft` being
 * what is typed now: on success the saved value (unless it was edited
 * meanwhile), on failure what was typed, with the server's reason.
 */
export function afterEnrollSave(draft: string | null, sent: string, outcome: { ok: true } | { ok: false; error: unknown }): { draft: string | null; error: string | null } {
  if (!outcome.ok) return { draft: draft ?? sent, error: apiErrorMessage(outcome.error, "The setting wasn't saved.") };
  return { draft: draft === sent ? null : draft, error: null };
}

/** The saved setting as the server reads it: the default when it is missing or not one it keeps. */
export function savedEnrollMinutes(v: unknown): number {
  return typeof v === 'number' && valid(v) ? v : DEFAULT_ENROLL_MINUTES;
}
