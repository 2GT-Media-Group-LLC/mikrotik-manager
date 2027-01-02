/**
 * Ping monitoring (#708): what may be set on a target, and how long its
 * history is kept.
 *
 * check_type is here so that a TCP or web check can be added as another type,
 * with what it needs (a port, a path) in the target's settings, through the
 * same table and API. Only ping exists now.
 */
export const CHECK_TYPES = ['icmp'] as const;
export type CheckType = (typeof CHECK_TYPES)[number];

export const MONITOR_LIMITS = {
  /** Targets switched on at once, over all sites. */
  maxTargets: 200,
  intervalSec: { min: 30, max: 3600, default: 60 },
  failThreshold: { min: 1, max: 10, default: 3 },
} as const;

/** Latency buckets are kept this long at most: a bit over the month shown. */
export const MONITOR_SAMPLE_DAYS = 35;

/** A `clients` row that is monitored, for NOT EXISTS: kept while it is, however long it's offline. */
export const MONITORED_CLIENT =
  'SELECT 1 FROM monitor_targets mt WHERE mt.enabled AND mt.client_mac = LOWER(clients.mac_address)';

export interface MonitorInput { checkType: CheckType; enabled: boolean; intervalSec: number; failThreshold: number }

const wholeNumber = (v: unknown, r: { min: number; max: number }): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= r.min && v <= r.max ? v : null;

/** Read a target's settings from a request, over what it has now. The address is never part of it. */
export function parseMonitorInput(
  body: unknown, base?: { interval_sec: number; fail_threshold: number },
): MonitorInput | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const checkType = b.check_type ?? 'icmp';
  if (!CHECK_TYPES.includes(checkType as CheckType)) return { error: `check_type must be one of: ${CHECK_TYPES.join(', ')}` };
  if (typeof b.enabled !== 'boolean') return { error: 'enabled must be true or false' };
  const { intervalSec: i, failThreshold: f } = MONITOR_LIMITS;
  const interval = b.interval_sec === undefined ? base?.interval_sec ?? i.default : wholeNumber(b.interval_sec, i);
  if (interval === null) return { error: `The interval must be a whole number of seconds from ${i.min} to ${i.max}.` };
  const threshold = b.fail_threshold === undefined ? base?.fail_threshold ?? f.default : wholeNumber(b.fail_threshold, f);
  if (threshold === null) return { error: `The number of missed pings must be a whole number from ${f.min} to ${f.max}.` };
  return { checkType: checkType as CheckType, enabled: b.enabled, intervalSec: interval, failThreshold: threshold };
}
