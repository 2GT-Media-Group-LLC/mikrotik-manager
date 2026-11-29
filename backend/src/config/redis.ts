import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://redis:6379';
// Optional Redis auth (outside review O3), passed outside the URL so any
// characters work. Set REDIS_PASSWORD in .env; compose gives it to both sides.
const auth = process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {};
// ioredis 6 speaks RESP3 by default. Every connection here, BullMQ's included,
// stays on RESP2, the protocol BullMQ's scripts and our pub/sub ran on under
// ioredis 5: RESP3 changes some reply shapes and gains us nothing.
const base = { ...auth, protocol: 2 as const };

export const redis = new Redis(redisUrl, {
  ...base,
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  lazyConnect: true,
});

redis.on('error', (err) => {
  console.error('Redis error:', err.message);
});

redis.on('connect', () => {
  console.log('Redis connected');
});

/**
 * Wait until Redis answers before anything that uses it starts (D507). After a
 * host reboot Docker restarts the containers in any order (depends_on only
 * orders `docker compose up`), so the backend can come up before Redis. The
 * connections retry on their own, but a BullMQ queue or worker made while
 * Redis is down keeps that first failure: polling, the scheduler and live
 * updates stayed broken until the backend was restarted by hand.
 */
export async function waitForRedis(
  client: Pick<Redis, 'status' | 'connect' | 'ping'> = redis,
  pauseMs = 1000,
  sayEveryMs = 30_000,
): Promise<void> {
  if (client.status === 'wait') await client.connect().catch(() => { /* it keeps retrying */ });
  let saidAt = 0;
  let why = 'not connected yet';
  for (;;) {
    if (client.status === 'ready') {
      let timer: NodeJS.Timeout | undefined;
      const answered = await Promise.race([
        client.ping().then(() => true, (e: Error) => { why = e.message; return false; }),
        new Promise<boolean>((r) => { timer = setTimeout(() => { why = 'no answer'; r(false); }, 5000); }),
      ]);
      clearTimeout(timer);
      if (answered) {
        if (saidAt) console.log('Redis is up; starting');
        return;
      }
    }
    if (Date.now() - saidAt >= sayEveryMs) {
      console.warn(`Waiting for Redis (${why})...`);
      saidAt = Date.now();
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
}

// Separate connection for BullMQ (requires maxRetriesPerRequest: null)
export function createRedisConnection(): Redis {
  const conn = new Redis(redisUrl, {
    ...base,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
  });
  // BullMQ removes its own error listener when a queue or worker closes, and
  // the connection then keeps retrying with none: ioredis printed "Unhandled
  // error event" for each retry while the backend shut down after Redis (D507).
  conn.on('error', () => { /* reported by the main connection */ });
  return conn;
}

/** Redis unreachable or gone, which the main connection already logs. */
export function isRedisConnectionError(err: unknown): boolean {
  const e = (err ?? {}) as { code?: unknown; syscall?: unknown; message?: unknown };
  if (e.syscall === 'connect' || e.syscall === 'getaddrinfo' || e.syscall === 'read') return true;
  if (typeof e.code === 'string' && ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(e.code)) return true;
  return typeof e.message === 'string' && /^Connection is closed/.test(e.message);
}

/**
 * Error listener for a BullMQ queue or worker. Without one BullMQ printed every
 * error in full, dozens a second while Redis was down (D507), repeating what the
 * main connection already says. Anything else is still logged.
 */
export function onQueueError<T extends { on(event: 'error', listener: (err: Error) => void): unknown }>(emitter: T, name: string): T {
  emitter.on('error', (err) => {
    if (!isRedisConnectionError(err)) console.error(`[${name}] error:`, err);
  });
  return emitter;
}

/**
 * Connection for the rate limiters (outside review S5). It never queues: while
 * Redis is unreachable a command fails at once and the limiter uses its
 * in-memory fallback. On the shared connection a command that had timed out
 * stayed queued and ran when Redis came back, long after the request.
 */
let limiterConnection: Redis | null = null;
export function limiterRedis(): Redis {
  if (!limiterConnection) {
    limiterConnection = new Redis(redisUrl, {
      ...base,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
    });
    limiterConnection.on('error', () => { /* reported by the main connection */ });
  }
  return limiterConnection;
}

/**
 * Open the rate limiter's connection at startup (D507). Made on first use, the
 * first request after a start found it still connecting, with no offline
 * queue to wait in, and fell back to the in-memory limiter with a warning.
 */
export async function readyLimiterRedis(timeoutMs = 5000): Promise<void> {
  const conn = limiterRedis();
  if (conn.status === 'ready') return;
  await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); conn.off('ready', done); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    conn.once('ready', done);
  });
}
