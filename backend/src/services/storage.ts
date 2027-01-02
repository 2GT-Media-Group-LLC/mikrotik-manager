// What takes the room in MikroMan's database, and emptying the two tables that
// can outgrow a disk (#771).

import { query, transaction } from '../config/database';
import { diskSpace, recordingPaused, type DiskSpace } from './diskSpace';

/** Tables that may be emptied by hand: history only, which fills again by itself. */
const CLEARABLE = { sessions: 'netflow_sessions', destinations: 'client_destinations' } as const;
export type Clearable = keyof typeof CLEARABLE;
export const isClearable = (v: unknown): v is Clearable => typeof v === 'string' && Object.hasOwn(CLEARABLE, v);

const NAMES: Record<string, string> = {
  netflow_sessions: 'Session log', client_destinations: 'Traffic destinations', events: 'Events and firewall logs',
  clients: 'Clients', dns_cache_names: 'DNS names', dns_answers: 'DNS answers', dns_name_counts: 'DNS lookups',
  client_traffic_daily: 'Daily traffic totals', proxy_connections: 'Proxy log', audit_log: 'Audit log',
};

export interface StorageInfo {
  disk: DiskSpace | null;
  paused: boolean;
  databaseBytes: number;
  tables: Array<{ table: string; name: string; bytes: number; rows: number; clear: Clearable | null }>;
}

export async function storageInfo(): Promise<StorageInfo> {
  const [disk, paused, db, tables] = await Promise.all([
    diskSpace(),
    recordingPaused(),
    query<{ bytes: string }>(`SELECT pg_database_size(current_database()) AS bytes`),
    // Rows are the planner's estimate: counting 200 million takes minutes.
    query<{ table: string; bytes: string; rows: string }>(
      `SELECT c.relname AS table, pg_total_relation_size(c.oid) AS bytes, GREATEST(c.reltuples, 0)::bigint AS rows
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind = 'r'
        ORDER BY 2 DESC`),
  ]);
  const clearOf = (t: string) => (Object.keys(CLEARABLE) as Clearable[]).find((k) => CLEARABLE[k] === t) ?? null;
  return {
    disk,
    paused,
    databaseBytes: Number(db[0]?.bytes ?? 0),
    tables: tables
      .filter((t, i) => i < 5 || clearOf(t.table))
      .map((t) => ({ table: t.table, name: NAMES[t.table] ?? t.table, bytes: Number(t.bytes), rows: Number(t.rows), clear: clearOf(t.table) })),
  };
}

/**
 * Empty a table and give its space back to the disk at once. Deleting rows
 * doesn't: Postgres keeps their space for new ones. Returns the bytes freed.
 */
export async function clearTable(what: Clearable): Promise<number> {
  const table = CLEARABLE[what];
  return transaction(async (client) => {
    // Waiting for the lock holds up every reader and writer behind it.
    await client.query(`SET LOCAL lock_timeout = '10s'`);
    await client.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    const size = await client.query(`SELECT pg_total_relation_size('${table}') AS bytes`);
    await client.query(`TRUNCATE ${table}`);
    return Number(size.rows[0].bytes);
  });
}

/** Postgres gave up waiting for the table: something was still reading or writing it. */
export const isLockTimeout = (e: unknown): boolean => (e as { code?: string })?.code === '55P03';
