/**
 * Downtime inside a reporting window (outside review P2-25).
 *
 * Availability used to count only outages that *started* inside the window,
 * and an outage still in progress counted as zero. A device down for days
 * showed 100% uptime in the dashboard, the fleet summary and the scheduled
 * customer report. Every outage that overlaps the window now counts, clipped
 * to it, and one still in progress lasts until now.
 *
 * Planned downtime (#674) doesn't count: an outage that began in a
 * maintenance window, or while MikroMan was rebooting or upgrading the device
 * (utils/plannedDowntime), is planned up to `planned_until`. Only what is left
 * after that counts against availability.
 */

export interface OutageRow {
  went_offline_at: string | Date;
  came_back_online_at: string | Date | null;
  /** The outage is planned up to here (#674); null when it isn't planned. */
  planned_until?: string | Date | null;
}

const ms = (v: string | Date) => new Date(v).getTime();

/** Where the outage ends: when it came back, or now while it lasts. */
function endOf(o: OutageRow, now: Date): number {
  return Math.min(o.came_back_online_at ? ms(o.came_back_online_at) : now.getTime(), now.getTime());
}

/** Where the counted part of the outage starts: after its planned part, if any. */
function countedFrom(o: OutageRow): number {
  const start = ms(o.went_offline_at);
  return o.planned_until ? Math.max(start, ms(o.planned_until)) : start;
}

/** Seconds of `o` that fall between windowStart and now and count against availability. */
export function outageSecondsInWindow(o: OutageRow, windowStart: Date, now: Date = new Date()): number {
  const start = Math.max(countedFrom(o), windowStart.getTime());
  const end = endOf(o, now);
  return end > start ? Math.round((end - start) / 1000) : 0;
}

/** Seconds of `o` between windowStart and now that were planned (#674). */
export function plannedSecondsInWindow(o: OutageRow, windowStart: Date, now: Date = new Date()): number {
  if (!o.planned_until) return 0;
  const start = Math.max(ms(o.went_offline_at), windowStart.getTime());
  const end = Math.min(endOf(o, now), ms(o.planned_until));
  return end > start ? Math.round((end - start) / 1000) : 0;
}

/** The outage's whole length so far: to its end, or to now while it lasts. */
export function outageLengthSeconds(o: OutageRow, now: Date = new Date()): number {
  const end = o.came_back_online_at ? ms(o.came_back_online_at) : now.getTime();
  return Math.max(0, Math.round((end - ms(o.went_offline_at)) / 1000));
}

/** The length of the part that counts: all of it, less the planned part. */
export function countedLengthSeconds(o: OutageRow, now: Date = new Date()): number {
  const end = o.came_back_online_at ? ms(o.came_back_online_at) : now.getTime();
  return Math.max(0, Math.round((end - countedFrom(o)) / 1000));
}

/** Planned from start to end (so far, for one still going): it doesn't count at all. */
export function isFullyPlanned(o: OutageRow, now: Date = new Date()): boolean {
  if (!o.planned_until) return false;
  const end = o.came_back_online_at ? ms(o.came_back_online_at) : now.getTime();
  return ms(o.planned_until) >= end;
}

/**
 * SQL for the counted seconds, over device_availability rows aliased `alias`,
 * with the window length as an interval expression (e.g. `$1::interval`). Use
 * with outageOverlapsSql in the WHERE clause. GREATEST skips a null
 * planned_until, so an unplanned outage counts from when it began.
 */
export function outageSecondsSql(window: string, alias = ''): string {
  const a = alias ? `${alias}.` : '';
  return `GREATEST(0, EXTRACT(EPOCH FROM (LEAST(COALESCE(${a}came_back_online_at, NOW()), NOW()) - GREATEST(${a}went_offline_at, ${a}planned_until, NOW() - ${window}))))`;
}

/** WHERE condition: the outage overlaps the last `window`. */
export function outageOverlapsSql(window: string, alias = ''): string {
  const a = alias ? `${alias}.` : '';
  return `(${a}came_back_online_at IS NULL OR ${a}came_back_online_at > NOW() - ${window}) AND ${a}went_offline_at < NOW()`;
}

/** WHERE condition: the outage isn't planned from start to end, so it counts as an outage (#674). */
export function outageCountsSql(alias = ''): string {
  const a = alias ? `${alias}.` : '';
  return `(${a}planned_until IS NULL OR ${a}planned_until < COALESCE(${a}came_back_online_at, NOW()))`;
}
