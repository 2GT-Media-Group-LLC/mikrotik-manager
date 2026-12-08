/**
 * The change-back time of a timed port change (#580), as the port editor
 * takes it: a datetime-local value in the browser's time.
 */

/** The server refuses anything sooner, so the entry is on the switch in time. */
export const MIN_LEAD_MS = 2 * 60_000;
export const MAX_DAYS = 366;

const pad = (n: number) => String(n).padStart(2, '0');

/** A datetime-local value for an instant, in the browser's time. */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The suggestion: this time tomorrow, on the hour (David's events change back the next day). */
export function defaultRevertAt(now = new Date()): string {
  const d = new Date(now.getTime() + 86_400_000);
  d.setMinutes(0, 0, 0);
  return toLocalInput(d);
}

/** Why a change-back time can't be used, or null. */
export function revertAtError(value: string, now = new Date()): string | null {
  if (!value) return 'Pick when to change back.';
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return 'That is not a valid date and time.';
  if (at.getTime() < now.getTime() + MIN_LEAD_MS) return 'Pick a time at least 2 minutes from now.';
  if (at.getTime() > now.getTime() + MAX_DAYS * 86_400_000) return `Pick a time within ${MAX_DAYS} days.`;
  return null;
}

/** The ISO instant to send for a datetime-local value. */
export const revertAtIso = (value: string): string => new Date(value).toISOString();

export const TIMED_STATUS: Record<string, { label: string; tone: 'blue' | 'green' | 'red' | 'amber' | 'gray' }> = {
  scheduled: { label: 'Scheduled', tone: 'blue' },
  done: { label: 'Changed back', tone: 'green' },
  failed: { label: 'Not back as it was', tone: 'red' },
  missed: { label: "Didn't run", tone: 'red' },
  removed: { label: 'Removed from switch', tone: 'amber' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
};
