/**
 * Maintenance windows and planned downtime (#674): the form, what a window's
 * repeat says in words, and how a planned outage reads in a device's history.
 * The server refuses the same things formErrors does (utils/maintenance.ts in
 * the backend), so the form says so before saving.
 */

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = new Map(WEEKDAYS.map((n, i) => [i, n]));
const DAY_SHORT = new Map(WEEKDAYS_SHORT.map((n, i) => [i, n]));
/** "Sunday", or "Sun" when short; 0 is Sunday. */
export function dayName(day: number, short = false): string {
  return (short ? DAY_SHORT : DAY_NAMES).get(day) ?? '';
}
/** The longest a weekly window's occurrence may last, as the server allows. */
export const MAX_WINDOW_MIN = 7 * 24 * 60;

export type WindowScope = 'all' | 'site' | 'devices';
export type WindowTiming = 'once' | 'weekly' | 'custom';

export interface WindowForm {
  name: string;
  note: string;
  scope: WindowScope;
  siteId: number | null;
  deviceIds: number[];
  timing: WindowTiming;
  /** datetime-local values, in the browser's time. */
  start: string;
  end: string;
  /** Weekly: days (0 = Sunday), start time HH:MM in the manager's time zone, how long. */
  days: number[];
  time: string;
  hours: string;
  minutes: string;
  /** Weekly: first day it applies, YYYY-MM-DD; empty for from now. */
  startsOn: string;
}

export function emptyWindowForm(): WindowForm {
  return {
    name: '', note: '', scope: 'devices', siteId: null, deviceIds: [], timing: 'once',
    start: '', end: '', days: [0], time: '02:00', hours: '1', minutes: '0', startsOn: '',
  };
}

/** The days and time of a weekly cron; null for any other cron. */
export function parseWeeklyCron(cron: string | null | undefined): { days: number[]; hour: number; minute: number } | null {
  const m = cron?.trim().match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:,[0-7])*)$/);
  if (!m) return null;
  const minute = Number(m[1]), hour = Number(m[2]);
  if (minute > 59 || hour > 23) return null;
  const days = m[3] === '*' ? [0, 1, 2, 3, 4, 5, 6] : [...new Set(m[3].split(',').map((d) => Number(d) % 7))].sort((a, b) => a - b);
  return { days, hour, minute };
}

/** The cron for these days at HH:MM, as the server writes it; null for a time that isn't one. */
export function weeklyCronFor(days: number[], time: string): string | null {
  const t = time.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!t || days.length === 0) return null;
  const set = [...new Set(days)].sort((a, b) => a - b);
  return `${Number(t[2])} ${Number(t[1])} * * ${set.length === 7 ? '*' : set.join(',')}`;
}

/** "Sunday", "Monday and Thursday", "Mon, Wed and Fri", "Every day". */
export function describeDays(days: number[]): string {
  const set = [...new Set(days)].sort((a, b) => a - b);
  if (set.length === 7) return 'Every day';
  if (set.length === 5 && set.every((d) => d >= 1 && d <= 5)) return 'Weekdays';
  if (set.length === 2 && set[0] === 0 && set[1] === 6) return 'Weekends';
  const names = set.map((d) => dayName(d, set.length > 2));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
}

/** "Every Sunday at 02:00 (Europe/Berlin)" for a weekly cron; the raw cron otherwise. */
export function describeRepeat(cron: string, timeZone: string, formatClockTime: (h: number, m: number) => string): string {
  const w = parseWeeklyCron(cron);
  if (!w) return `Repeats (${cron})`;
  const days = describeDays(w.days);
  const when = w.days.length === 1 ? `Every ${days}` : days;
  return `${when} at ${formatClockTime(w.hour, w.minute)} (${timeZone})`;
}

/** "45 min", "2 h", "1 h 30 min", "3 days". */
export function formatSpan(seconds: number): string {
  const min = Math.round(seconds / 60);
  if (min < 1) return `${Math.max(0, Math.round(seconds))} s`;
  if (min < 60) return `${min} min`;
  if (min >= 48 * 60) return `${Math.round(min / 1440)} days`;
  const h = Math.floor(min / 60), rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

const durationMin = (f: WindowForm) => (Number(f.hours) || 0) * 60 + (Number(f.minutes) || 0);

export type WindowFormErrors = Partial<Record<'name' | 'scope' | 'end' | 'days' | 'time' | 'duration', string>>;

/** What the server would refuse, by field. Empty when the form can be saved. */
export function windowFormErrors(f: WindowForm): WindowFormErrors {
  const e: WindowFormErrors = {};
  if (!f.name.trim()) e.name = 'Give the window a name.';
  else if (f.name.trim().length > 100) e.name = 'The name can be at most 100 characters.';
  if (f.scope === 'site' && f.siteId == null) e.scope = 'Choose the site the window covers.';
  if (f.scope === 'devices' && f.deviceIds.length === 0) e.scope = 'Choose at least one device, or cover a site or every device.';
  if (f.timing === 'once') {
    if (!f.start || !f.end) e.end = 'Give the start and the end.';
    else if (new Date(f.end).getTime() <= new Date(f.start).getTime()) e.end = 'The window must end after it starts.';
  } else if (f.timing === 'weekly') {
    if (f.days.length === 0) e.days = 'Choose at least one day of the week.';
    if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(f.time)) e.time = 'Give the start time as HH:MM.';
    const hours = Number(f.hours), minutes = Number(f.minutes);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || minutes < 0) e.duration = 'Give how long it lasts in whole hours and minutes.';
    else if (durationMin(f) <= 0) e.duration = 'The window must last at least a minute.';
    else if (durationMin(f) > MAX_WINDOW_MIN) e.duration = 'A weekly window can last at most a week.';
  }
  return e;
}

/** The request body for the form, as the server reads it. */
export function windowPayload(f: WindowForm): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: f.name.trim(),
    note: f.note.trim() || null,
    scope: f.scope,
    site_id: f.scope === 'site' ? f.siteId : null,
    device_ids: f.scope === 'devices' ? f.deviceIds : [],
  };
  if (f.timing === 'once') {
    // datetime-local has no zone; converting here sends the moment the user meant.
    body.start_at = new Date(f.start).toISOString();
    body.end_at = new Date(f.end).toISOString();
    body.recurring_cron = null;
  } else if (f.timing === 'weekly') {
    body.weekly = {
      days: [...f.days].sort((a, b) => a - b),
      time: f.time,
      duration_min: durationMin(f),
      starts_on: f.startsOn ? new Date(`${f.startsOn}T00:00`).toISOString() : null,
    };
  }
  return body;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A datetime-local value for an instant, in the browser's time. */
export function toLocalInput(iso: string | Date): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface WindowLike {
  name: string;
  note?: string | null;
  site_id?: number | null;
  device_ids: number[];
  start_at: string;
  end_at: string;
  recurring_cron: string | null;
}

/** The form for editing a stored window. A cron the form can't show stays as it is ('custom'). */
export function windowFormFrom(w: WindowLike): WindowForm {
  const f = emptyWindowForm();
  f.name = w.name;
  f.note = w.note ?? '';
  f.scope = w.site_id != null ? 'site' : w.device_ids.length ? 'devices' : 'all';
  f.siteId = w.site_id ?? null;
  f.deviceIds = [...w.device_ids];
  if (!w.recurring_cron) {
    f.timing = 'once';
    f.start = toLocalInput(w.start_at);
    f.end = toLocalInput(w.end_at);
    return f;
  }
  const weekly = parseWeeklyCron(w.recurring_cron);
  if (!weekly) { f.timing = 'custom'; return f; }
  const minutes = Math.round((new Date(w.end_at).getTime() - new Date(w.start_at).getTime()) / 60_000);
  f.timing = 'weekly';
  f.days = weekly.days;
  f.time = `${pad(weekly.hour)}:${pad(weekly.minute)}`;
  f.hours = String(Math.floor(minutes / 60));
  f.minutes = String(minutes % 60);
  f.startsOn = toLocalInput(w.start_at).slice(0, 10);
  return f;
}

export interface OutageLike {
  went_offline_at: string;
  came_back_online_at: string | null;
  planned_until?: string | null;
  planned_reason?: string | null;
}

/**
 * How an outage counts (#674): 'planned' throughout, 'partly' planned (the
 * device stayed down after its planned period), or 'counted'. With the
 * planned and counted seconds, for the history.
 */
export function outageCounting(o: OutageLike, now: Date = new Date()): { kind: 'planned' | 'partly' | 'counted'; plannedSec: number; countedSec: number } {
  const start = new Date(o.went_offline_at).getTime();
  const end = o.came_back_online_at ? new Date(o.came_back_online_at).getTime() : now.getTime();
  const total = Math.max(0, (end - start) / 1000);
  if (!o.planned_until) return { kind: 'counted', plannedSec: 0, countedSec: total };
  const plannedEnd = Math.min(end, Math.max(start, new Date(o.planned_until).getTime()));
  const plannedSec = (plannedEnd - start) / 1000;
  const countedSec = Math.max(0, total - plannedSec);
  return { kind: countedSec > 0 ? 'partly' : 'planned', plannedSec, countedSec };
}

/** The line that says why an outage didn't count, or only partly did. */
export function outagePlannedNote(o: OutageLike, now: Date = new Date()): string | null {
  const c = outageCounting(o, now);
  if (c.kind === 'counted') return null;
  const why = o.planned_reason ? ` during ${o.planned_reason}` : '';
  return c.kind === 'planned'
    ? `Planned${why}: not counted against availability.`
    : `Planned${why} for the first ${formatSpan(c.plannedSec)}; the ${formatSpan(c.countedSec)} after that counted.`;
}
