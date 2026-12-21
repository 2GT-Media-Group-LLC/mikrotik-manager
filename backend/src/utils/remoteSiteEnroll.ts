/**
 * How long a remote site may wait for its first handshake (#567, S10). A
 * site whose script wasn't run in time has its peer taken off the hub, so
 * an old script can't connect any more. 0 means sites never expire.
 */
export const ENROLL_MINUTES_KEY = 'remote_site_enroll_minutes';
export const DEFAULT_ENROLL_MINUTES = 30;
const MIN = 5;
const MAX = 1440;

/** Why a value can't be the setting; null when it can. */
export function enrollMinutesProblem(v: unknown): string | null {
  if (v === 0 || (typeof v === 'number' && Number.isInteger(v) && v >= MIN && v <= MAX)) return null;
  return `${ENROLL_MINUTES_KEY} must be 0 (never expire) or a whole number of minutes from ${MIN} to ${MAX}.`;
}

/** The setting as stored; the default when it is missing or isn't one it could be. */
export function enrollMinutes(stored: unknown): number {
  return enrollMinutesProblem(stored) === null ? stored as number : DEFAULT_ENROLL_MINUTES;
}

/** What an expired site's status says, with the minutes it waited. */
export function expiredReason(minutes: number | null): string {
  const within = minutes ? `within ${minutes} minutes` : 'in time';
  return `The script wasn't run ${within}, so its peer was removed from the hub. Remove the site and start over.`;
}
