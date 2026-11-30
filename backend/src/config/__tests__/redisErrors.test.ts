import { EventEmitter } from 'events';
import { createRedisConnection, isRedisConnectionError, limiterRedis, onQueueError, readyLimiterRedis } from '../redis';

// D507: noise in the log while Redis was down or stopped before the backend.
describe('Redis connection errors', () => {
  const connErr = (code: string, syscall: string) => Object.assign(new Error(`${syscall} ${code} redis`), { code, syscall });

  it('knows a lost connection from anything else', () => {
    expect(isRedisConnectionError(connErr('ECONNREFUSED', 'connect'))).toBe(true);
    expect(isRedisConnectionError(connErr('ENOTFOUND', 'getaddrinfo'))).toBe(true);
    expect(isRedisConnectionError(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isRedisConnectionError(new Error('Connection is closed.'))).toBe(true);
    expect(isRedisConnectionError(new Error('NOAUTH Authentication required.'))).toBe(false);
    expect(isRedisConnectionError(new Error('Missing lock for job 12. moveToFinished'))).toBe(false);
    expect(isRedisConnectionError(undefined)).toBe(false);
  });

  it('queue and worker errors: drops lost connections, logs the rest', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const q = onQueueError(new EventEmitter(), 'poll-fast');
      q.emit('error', connErr('ECONNREFUSED', 'connect'));
      q.emit('error', connErr('ENOTFOUND', 'getaddrinfo'));
      expect(spy).not.toHaveBeenCalled();
      const other = new Error('NOAUTH Authentication required.');
      q.emit('error', other);
      expect(spy).toHaveBeenCalledWith('[poll-fast] error:', other);
    } finally {
      spy.mockRestore();
    }
  });

  it('BullMQ connections keep an error listener of their own', () => {
    const conn = createRedisConnection();
    try {
      // BullMQ adds and later removes its own; this one stays, so ioredis never
      // prints "Unhandled error event" for a connection BullMQ has let go of.
      expect(conn.listenerCount('error')).toBe(1);
    } finally {
      conn.disconnect();
    }
  });

  it('the rate limiter connection is opened before requests arrive, and startup never hangs on it', async () => {
    // Nothing listens here, so it never becomes ready: the wait gives up.
    // ioredis keeps a 'ready' listener of its own while a connect attempt is
    // still open, which on a slow runner outlasts the 50 ms wait, so check
    // only that the wait took its own listener off again.
    const conn = limiterRedis();
    const once = jest.spyOn(conn, 'once');
    const off = jest.spyOn(conn, 'off');
    const started = Date.now();
    await readyLimiterRedis(50);
    expect(Date.now() - started).toBeLessThan(2000);
    const ours = once.mock.calls.find(([event]) => event === 'ready')?.[1];
    expect(ours).toBeDefined();
    expect(off).toHaveBeenCalledWith('ready', ours);
    expect(conn.listeners('ready')).not.toContain(ours);
    once.mockRestore();
    off.mockRestore();
    conn.disconnect();
  });
});
