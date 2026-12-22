/**
 * How long a Sessions search may run before Postgres stops it (#684), in
 * seconds. A slow server needs longer for a wide range. The most is well under
 * the 300 seconds nginx waits, and keeps a slow search from holding its
 * database connections for long.
 */
export const SESSION_SEARCH_LIMIT_KEY = 'sessions_search_timeout_sec';
export const DEFAULT_SESSION_SEARCH_SEC = 25;
export const MIN_SESSION_SEARCH_SEC = 10;
export const MAX_SESSION_SEARCH_SEC = 120;

export function isSessionSearchLimit(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= MIN_SESSION_SEARCH_SEC && v <= MAX_SESSION_SEARCH_SEC;
}

export const sessionSearchLimit = (saved: unknown): number => (isSessionSearchLimit(saved) ? saved : DEFAULT_SESSION_SEARCH_SEC);
