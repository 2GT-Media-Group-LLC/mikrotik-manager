import { Pool } from 'pg';
import dotenv from 'dotenv';
import { previewContext } from '../utils/previewContext';
import { isDbWrite } from '../utils/changePreview';

dotenv.config();

/**
 * DB_PASSWORD, when set, is put into the URL percent-encoded (outside review
 * O3): written into the URL by hand, a generated password containing '/', '@'
 * or ':' broke it and with it the whole stack. (pg's own `password` option
 * can't be used: a password-less URL overrides it with undefined.)
 */
export function databaseUrl(url: string | undefined, password: string | undefined): string | undefined {
  if (!url || !password) return url;
  const u = new URL(url);
  // Encoded in full: the URL setter leaves '@', '%' and '#' as they are.
  u.password = encodeURIComponent(password);
  return u.toString();
}

export const pool = new Pool({
  connectionString: databaseUrl(process.env.DATABASE_URL, process.env.DB_PASSWORD),
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  // No JIT. The planner's cost estimate for the client-list queries (the
  // correlated sighting ranking in utils/clientPorts) is in the hundreds of
  // millions, so Postgres compiled ~166 functions on every run: 2.7 s of JIT
  // for a query that executes in 0.1 s, and one open dashboard on a fleet of
  // about a hundred devices kept every core busy. Nothing here runs long
  // enough to earn it back.
  options: '-c jit=off',
});

pool.on('error', (err) => {
  console.error('PostgreSQL pool error:', err);
});

export async function query<T = Record<string, unknown>>(
  text: string,
  params?: unknown[]
): Promise<T[]> {
  // During "Review changes" (#255) nothing is applied, so nothing is recorded
  // either: writes are skipped and reads see the database as it is.
  const preview = previewContext();
  if (preview && isDbWrite(text)) {
    preview.skippedDbWrites++;
    return [];
  }
  const client = await pool.connect();
  try {
    const result = await client.query(text, params);
    return result.rows as T[];
  } finally {
    client.release();
  }
}

/**
 * A read that Postgres itself stops after `ms` (#697). The browser gives up on
 * a request after 30 seconds, but the query it started runs on; with a page
 * that refreshes, every refresh added another, and a big Clients page kept all
 * cores busy. Fails with code 57014 (query_canceled) when the time is up.
 *
 * With `signal`, the query is cancelled in Postgres when it aborts: nobody is
 * waiting for the answer any more (#684).
 */
export async function queryWithTimeout<T = Record<string, unknown>>(
  text: string,
  params: unknown[] | undefined,
  ms: number,
  signal?: AbortSignal,
): Promise<T[]> {
  const aborted = () => Object.assign(new Error('The query was cancelled'), { code: '57014' });
  if (signal?.aborted) throw aborted();
  const client = await pool.connect();
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    const pid = (client as unknown as { processID?: number }).processID;
    if (pid) pool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined);
  };
  try {
    await client.query(`SET statement_timeout = ${Math.max(1, Math.floor(ms))}`);
    if (signal?.aborted) throw aborted();
    signal?.addEventListener('abort', cancel, { once: true });
    const result = await client.query(text, params);
    return result.rows as T[];
  } finally {
    signal?.removeEventListener('abort', cancel);
    // The cancel can arrive after this query ended: the connection is closed,
    // so it never hits the next query that would have used it.
    if (cancelled) client.release(true);
    else {
      await client.query('RESET statement_timeout').catch(() => undefined);
      client.release();
    }
  }
}

/** Postgres stopped the statement: statement_timeout or a cancel. */
export const isQueryTimeout = (err: unknown): boolean => (err as { code?: string })?.code === '57014';

export async function queryOne<T = Record<string, unknown>>(
  text: string,
  params?: unknown[]
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export async function transaction<T>(
  fn: (client: import('pg').PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    // A preview's transaction is always undone.
    await client.query(previewContext() ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
