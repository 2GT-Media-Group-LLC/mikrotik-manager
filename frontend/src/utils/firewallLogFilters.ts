/**
 * Firewall Logs filters (#489): kept in this browser so the page opens the
 * way it was left, with a Reset that puts them back to the defaults, and a
 * custom from/to window besides the fixed periods.
 *
 * Hidden rules, the grouped/raw view and Resolve names are kept separately
 * (they're how you like to read the page, not what you're looking for), so
 * Reset leaves them alone.
 */
export interface LogFilters {
  search: string;
  deviceId: string;
  action: string;
  protocol: string;
  rule: string;
  fromZone: string;
  toZone: string;
  /** A fixed period ('1h', '24h', ...) or 'custom'. */
  range: string;
  /** A custom window, as a datetime-local input holds it (local time). */
  from: string;
  to: string;
}

export const DEFAULT_LOG_FILTERS: LogFilters = {
  search: '', deviceId: '', action: '', protocol: '', rule: '', fromZone: '', toZone: '',
  range: '24h', from: '', to: '',
};

export const FILTERS_KEY = 'firewall-logs:filters';

const STRING_MAX = 256;
/** What a datetime-local input holds: local time, to the minute. */
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/**
 * The stored filters, each checked; anything missing or odd falls back to
 * its default. `ranges` are the fixed periods the page offers.
 */
export function readLogFilters(raw: string | null, ranges: readonly string[]): LogFilters {
  let v: unknown;
  try { v = JSON.parse(raw ?? 'null'); } catch { v = null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...DEFAULT_LOG_FILTERS };
  const o = v as Partial<Record<keyof LogFilters, unknown>>;
  // Every default is empty except the period, so a bad value reads as ''.
  const str = (x: unknown) => (typeof x === 'string' && x.length <= STRING_MAX ? x : '');
  const range = str(o.range);
  const from = str(o.from);
  const to = str(o.to);
  const deviceId = str(o.deviceId);
  return {
    search: str(o.search),
    deviceId: /^\d+$/.test(deviceId) ? deviceId : '',
    action: str(o.action),
    protocol: str(o.protocol),
    rule: str(o.rule),
    fromZone: str(o.fromZone),
    toZone: str(o.toZone),
    range: range === 'custom' || ranges.includes(range) ? range : DEFAULT_LOG_FILTERS.range,
    from: LOCAL_TIME.test(from) ? from : '',
    to: LOCAL_TIME.test(to) ? to : '',
  };
}

/** True when nothing differs from the defaults, so Reset has nothing to do. */
export function isDefaultLogFilters(f: LogFilters): boolean {
  const d = DEFAULT_LOG_FILTERS;
  return f.search === d.search && f.deviceId === d.deviceId && f.action === d.action
    && f.protocol === d.protocol && f.rule === d.rule && f.fromZone === d.fromZone
    && f.toZone === d.toZone && f.range === d.range;
}

/**
 * A custom window as the API takes it: `since` and, when an end is set,
 * `until`. An error instead when it can't be asked for: no start, a time
 * that isn't one, or an end that isn't after the start.
 */
export function customWindow(from: string, to: string): { since: string; until?: string } | { error: string } {
  const start = LOCAL_TIME.test(from) ? new Date(from) : null;
  if (!start || Number.isNaN(start.getTime())) return { error: 'Pick a start date and time.' };
  if (!to) return { since: start.toISOString() };
  const end = LOCAL_TIME.test(to) ? new Date(to) : null;
  if (!end || Number.isNaN(end.getTime())) return { error: 'The end isn\'t a date and time.' };
  if (end <= start) return { error: 'The end must be after the start.' };
  return { since: start.toISOString(), until: end.toISOString() };
}

/** A Date as a datetime-local input wants it: local time, to the minute. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
