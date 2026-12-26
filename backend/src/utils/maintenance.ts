import { lastMatch } from './cron';

/**
 * Whether a maintenance window covers a device right now (P2-26).
 *
 * Two things used to stop windows working at all:
 *   - The UI never offered a device choice and saved an empty list, which
 *     matched no device. An empty list now means every device.
 *   - `recurring_cron` was stored but never read, so a weekly window worked
 *     once. For a repeating window, `start_at` is the first occurrence (it
 *     suppresses nothing before then) and `end_at - start_at` is how long each
 *     occurrence lasts; the cron says when an occurrence starts, in the
 *     manager's time zone.
 */

export interface MaintenanceWindowRow {
  id?: number;
  name?: string;
  device_ids: number[] | null;
  /**
   * Every device in that site, now and added later (D589, #674). Not optional:
   * a query that left it out made a one-site window cover every site.
   */
  site_id: number | null;
  start_at: string | Date;
  end_at: string | Date;
  recurring_cron: string | null;
  active: boolean;
}

/** Occurrences longer than a week are treated as a week, to bound the search. */
const MAX_OCCURRENCE_MIN = 7 * 24 * 60;

/** A device as a window sees it: which one, and in which site. */
export interface WindowDevice { id: number; site_id: number | null }

/** Whether the window is meant for this device at all, whatever the time. */
export function windowIncludes(w: MaintenanceWindowRow, device: WindowDevice): boolean {
  if (w.site_id != null && w.site_id !== device.site_id) return false;
  const ids = w.device_ids ?? [];
  return ids.length === 0 || ids.includes(device.id);
}

/**
 * The occurrence of the window that covers `now`, or null when none does.
 * For a one-off window that is the window itself; for a repeating one, the
 * occurrence that started most recently and hasn't ended yet.
 */
export function coveringOccurrence(
  w: MaintenanceWindowRow, device: WindowDevice, now: Date = new Date(), timeZone = 'UTC',
): { start: Date; end: Date } | null {
  if (!w.active || !windowIncludes(w, device)) return null;

  const start = new Date(w.start_at).getTime();
  const end = new Date(w.end_at).getTime();
  if (!(end > start)) return null;
  const t = now.getTime();

  const cron = w.recurring_cron?.trim();
  if (!cron) return t >= start && t <= end ? { start: new Date(start), end: new Date(end) } : null;

  if (t < start) return null;
  const durationMin = Math.min(Math.ceil((end - start) / 60_000), MAX_OCCURRENCE_MIN);
  const thisMinute = Math.floor(t / 60_000) * 60_000;
  // Only the latest start matters: an earlier one ended before it would.
  const at = lastMatch(cron, now, Math.max(thisMinute - durationMin * 60_000, start - 60_000), timeZone)?.getTime();
  return at !== undefined && t <= at + (end - start) ? { start: new Date(at), end: new Date(at + (end - start)) } : null;
}

export function windowCovers(
  w: MaintenanceWindowRow, device: WindowDevice, now: Date = new Date(), timeZone = 'UTC',
): boolean {
  return coveringOccurrence(w, device, now, timeZone) !== null;
}

/** What a window covers (#674): one site, chosen devices, or every device. */
export type WindowScope = 'site' | 'devices' | 'all';

export function windowScope(w: Pick<MaintenanceWindowRow, 'site_id' | 'device_ids'>): WindowScope {
  if (w.site_id != null) return 'site';
  return (w.device_ids ?? []).length > 0 ? 'devices' : 'all';
}

/**
 * The cron for a weekly window: these days (0 = Sunday) at this time of day,
 * in the manager's time zone. Every day is `*`.
 */
export function weeklyCron(days: number[], hour: number, minute: number): string {
  const set = [...new Set(days.map((d) => d % 7))].sort((a, b) => a - b);
  return `${minute} ${hour} * * ${set.length === 7 ? '*' : set.join(',')}`;
}

/** The days and time of a cron weeklyCron could have written; null for any other. */
export function parseWeeklyCron(cron: string | null | undefined): { days: number[]; hour: number; minute: number } | null {
  const m = cron?.trim().match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:,[0-7])*)$/);
  if (!m) return null;
  const minute = Number(m[1]), hour = Number(m[2]);
  if (minute > 59 || hour > 23) return null;
  const days = m[3] === '*' ? [0, 1, 2, 3, 4, 5, 6] : [...new Set(m[3].split(',').map((d) => Number(d) % 7))].sort((a, b) => a - b);
  return { days, hour, minute };
}

/** A window as it is stored, from the form or the API (#674). */
export interface WindowInput {
  name: string;
  note: string | null;
  site_id: number | null;
  device_ids: number[];
  start_at: Date;
  end_at: Date;
  recurring_cron: string | null;
}

/** The longest a window, or one occurrence of a weekly one, may last. */
export const MAX_WINDOW_MIN = 7 * 24 * 60;

const positiveId = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
};

/**
 * Read a window from a request body, over `base` (the stored window, for an
 * edit). Scope is `site` (site_id), `devices` (device_ids, at least one) or
 * `all`; without `scope`, it follows the fields as before (an empty device
 * list is every device). Timing is a one-off (start_at, end_at), weekly
 * (`weekly: { days, time: "HH:MM", duration_min, starts_on? }`, the time in
 * the manager's time zone), or any cron through `recurring_cron` with
 * start_at and end_at as for the API before. Returns the reason when it's
 * refused, worded for the form.
 */
export function parseWindowInput(
  raw: Record<string, unknown>, base: Partial<WindowInput> = {}, now: Date = new Date(),
): WindowInput | { error: string } {
  const name = typeof raw.name === 'string' ? raw.name.trim() : base.name ?? '';
  if (!name) return { error: 'Give the window a name.' };
  if (name.length > 100) return { error: 'The name can be at most 100 characters.' };

  const noteRaw = 'note' in raw ? raw.note : base.note ?? null;
  if (noteRaw != null && typeof noteRaw !== 'string') return { error: 'The note must be text.' };
  const note = typeof noteRaw === 'string' && noteRaw.trim() ? noteRaw.trim() : null;
  if (note && note.length > 500) return { error: 'The note can be at most 500 characters.' };

  // Scope.
  const siteRaw = 'site_id' in raw ? raw.site_id : base.site_id ?? null;
  const idsRaw = 'device_ids' in raw ? raw.device_ids : base.device_ids ?? [];
  if (idsRaw != null && !Array.isArray(idsRaw)) return { error: 'device_ids must be a list of device ids.' };
  const ids = (idsRaw ?? []) as unknown[];
  const deviceIds = ids.map(positiveId);
  if (deviceIds.some((d) => d === null)) return { error: 'device_ids must be a list of device ids.' };
  const scope = raw.scope ?? (siteRaw != null ? 'site' : deviceIds.length ? 'devices' : 'all');
  let site_id: number | null = null;
  let device_ids: number[] = [];
  if (scope === 'site') {
    site_id = positiveId(siteRaw);
    if (site_id === null) return { error: 'Choose the site the window covers.' };
  } else if (scope === 'devices') {
    device_ids = [...new Set(deviceIds as number[])];
    if (device_ids.length === 0) return { error: 'Choose at least one device, or cover a site or every device.' };
  } else if (scope !== 'all') {
    return { error: 'scope must be site, devices or all.' };
  }

  // Timing.
  const weekly = raw.weekly as { days?: unknown; time?: unknown; duration_min?: unknown; starts_on?: unknown } | null | undefined;
  if (weekly != null) {
    if (typeof weekly !== 'object') return { error: 'weekly must be an object.' };
    const days = Array.isArray(weekly.days) ? weekly.days : [];
    if (!days.length || days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) {
      return { error: 'Choose at least one day of the week.' };
    }
    const t = typeof weekly.time === 'string' ? weekly.time.match(/^([01]?\d|2[0-3]):([0-5]\d)$/) : null;
    if (!t) return { error: 'Give the start time as HH:MM.' };
    const duration = Number(weekly.duration_min);
    if (!Number.isInteger(duration) || duration <= 0) return { error: 'The window must last at least a minute.' };
    if (duration > MAX_WINDOW_MIN) return { error: 'A weekly window can last at most a week.' };
    const from = weekly.starts_on == null || weekly.starts_on === '' ? now : new Date(String(weekly.starts_on));
    if (Number.isNaN(from.getTime())) return { error: 'The start date isn\'t a valid date.' };
    return {
      name, note, site_id, device_ids,
      start_at: from, end_at: new Date(from.getTime() + duration * 60_000),
      recurring_cron: weeklyCron(days as number[], Number(t[1]), Number(t[2])),
    };
  }

  const startRaw = 'start_at' in raw ? raw.start_at : base.start_at;
  const endRaw = 'end_at' in raw ? raw.end_at : base.end_at;
  if (startRaw == null || endRaw == null || startRaw === '' || endRaw === '') return { error: 'Give the start and the end.' };
  const start_at = new Date(startRaw as string);
  const end_at = new Date(endRaw as string);
  if (Number.isNaN(start_at.getTime()) || Number.isNaN(end_at.getTime())) return { error: 'The start and end must be valid dates.' };
  if (end_at <= start_at) return { error: 'The window must end after it starts.' };
  const cronRaw = 'recurring_cron' in raw ? raw.recurring_cron : base.recurring_cron ?? null;
  const recurring_cron = typeof cronRaw === 'string' && cronRaw.trim() ? cronRaw.trim() : null;
  if (recurring_cron) {
    if (recurring_cron.split(/\s+/).length !== 5) return { error: 'recurring_cron must have five fields (minute hour day month weekday).' };
    if (end_at.getTime() - start_at.getTime() > MAX_WINDOW_MIN * 60_000) {
      return { error: 'Each occurrence of a repeating window can last at most a week.' };
    }
  }
  return { name, note, site_id, device_ids, start_at, end_at, recurring_cron };
}
