// What takes the room in MikroMan's database, and emptying the two tables that
// can outgrow a disk (#771).

import { query, transaction } from '../config/database';
import { diskSpace, recordingPaused, type DiskSpace } from './diskSpace';
import { lockSessions, renewEmptySessions, sessionStorage, stopConversion, type Waiting } from './netflow/sessionPartitions';

/** Tables that may be emptied by hand: history only, which fills again by itself. */
const CLEARABLE = { sessions: 'netflow_sessions', destinations: 'client_destinations' } as const;
export type Clearable = keyof typeof CLEARABLE;
export const isClearable = (v: unknown): v is Clearable => typeof v === 'string' && Object.hasOwn(CLEARABLE, v);

const NAMES: Record<string, string> = {
  netflow_sessions: 'Session log', client_destinations: 'Traffic destinations', events: 'Events and firewall logs',
  clients: 'Clients', dns_cache_names: 'DNS names', dns_answers: 'DNS answers', dns_name_counts: 'DNS lookups',
  client_traffic_daily: 'Daily traffic totals', proxy_connections: 'Proxy log', audit_log: 'Audit log',
};

/**
 * What the Storage card reads, and shows when asked. A table kept in
 * partitions (the session log, by day) counts as one. Rows are the planner's
 * estimate: counting 200 million takes minutes.
 */
export const TABLE_SIZES_SQL = `SELECT COALESCE(p.relname, c.relname) AS "table",
       SUM(pg_total_relation_size(c.oid)) AS bytes,
       SUM(GREATEST(c.reltuples, 0))::bigint AS rows
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_inherits i ON i.inhrelid = c.oid
  LEFT JOIN pg_class p ON p.oid = i.inhparent
 WHERE n.nspname = current_schema() AND c.relkind = 'r'
 GROUP BY 1
 ORDER BY 2 DESC`;

export interface StorageInfo {
  disk: DiskSpace | null;
  paused: boolean;
  databaseBytes: number;
  /** Whether the session log gives its space back by itself as days pass (sessionPartitions). */
  sessions: { byDay: boolean; waiting: Waiting; oldUntil: string | null };
  sql: string;
  tables: Array<{ table: string; name: string; bytes: number; rows: number; clear: Clearable | null }>;
}

export async function storageInfo(): Promise<StorageInfo> {
  const [disk, paused, db, tables, sessions] = await Promise.all([
    diskSpace(),
    recordingPaused(),
    query<{ bytes: string }>(`SELECT pg_database_size(current_database()) AS bytes`),
    query<{ table: string; bytes: string; rows: string }>(TABLE_SIZES_SQL),
    sessionStorage(),
  ]);
  const clearOf = (t: string) => (Object.keys(CLEARABLE) as Clearable[]).find((k) => CLEARABLE[k] === t) ?? null;
  return {
    disk,
    paused,
    databaseBytes: Number(db[0]?.bytes ?? 0),
    sessions,
    sql: TABLE_SIZES_SQL,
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
  if (what === 'sessions') await stopConversion();
  return transaction(async (client) => {
    // Waiting for the lock holds up every reader and writer behind it.
    await client.query(`SET LOCAL lock_timeout = '10s'`);
    if (what === 'sessions') await lockSessions(client);
    else await client.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    const size = await client.query(
      `SELECT pg_total_relation_size('${table}') + COALESCE((SELECT SUM(pg_total_relation_size(inhrelid)) FROM pg_inherits WHERE inhparent = '${table}'::regclass), 0) AS bytes`);
    await client.query(`TRUNCATE ${table}`);
    if (what === 'sessions') await renewEmptySessions(client);
    return Number(size.rows[0].bytes);
  });
}

/** Postgres gave up waiting for the table: something was still reading or writing it. */
export const isLockTimeout = (e: unknown): boolean => (e as { code?: string })?.code === '55P03';
