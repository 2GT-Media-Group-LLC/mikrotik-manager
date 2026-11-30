/**
 * Expiry for a scheduler gate key (the Redis key that records when a periodic
 * task last ran): its interval plus ten minutes of slack.
 *
 * A missing key reads as "never ran", so a key that expires before its
 * interval makes the task run on every scheduler tick. That happened with a
 * fixed 10-minute expiry: daily and hourly tasks ran about every 10 minutes.
 */
export function gateTtlSeconds(intervalMs: number): number {
  const sec = Math.ceil((Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 0) / 1000);
  return sec + 600;
}

export type PollLane = 'fast' | 'slow' | 'logs' | 'macscan';

/**
 * How long a device's first poll of a lane waits when no gate key says when
 * it last ran: after the stack was down longer than an interval, after Redis
 * lost its keys, or for a device just added (D507). Without it every device's
 * fast, log and slow polls all started in the same scheduler tick, each with
 * its own login (and TLS handshake), which a small unit such as an SXTsq
 * feels. Fast polls go first, then logs, then the slow poll, each spread
 * across devices by a fixed offset from the device id, so a restart is
 * staggered the same way each time. Never more than half the lane's interval.
 */
export function firstPollDelayMs(lane: PollLane, deviceId: number, intervalMs: number): number {
  const [base, spread] = lane === 'fast' ? [0, 10_000] : lane === 'logs' ? [15_000, 15_000]
    : lane === 'slow' ? [30_000, 30_000] : [45_000, 30_000];
  // Knuth's multiplicative hash: neighbouring ids land far apart.
  const offset = (Math.imul(deviceId >>> 0, 2654435761) >>> 0) % spread;
  return Math.min(base + offset, Math.max(0, Math.floor(intervalMs / 2)));
}
