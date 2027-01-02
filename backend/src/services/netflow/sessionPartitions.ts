// The session log is kept in one partition per day (#771), so that keeping
// fewer days gives disk space back: dropping a day deletes its files, where
// deleting rows leaves their space in the table for new ones.
//
// An install from before 1.3 has everything in one plain table, which can be
// far bigger than the free space and hold hundreds of millions of rows, so no
// row is ever copied. The old table becomes the first partition, holding
// everything up to a day or two from now:
//
//   1. A CHECK that every row ends before that moment is added, unvalidated
//      (an instant), and then validated. That reads the table once, in the
//      background, while it's read and written as usual.
//   2. With the CHECK in place Postgres takes the table in as a partition
//      without looking at a row, so the change-over is a few milliseconds in
//      one transaction: it happened, or it didn't.
//
// Nothing else has to know: readers and writers use netflow_sessions before,
// during and after. Retention drops the old table when its last row is past.
//
// Partitions are bounded in UTC whatever the time zone of the server, the
// database or the app.

import type { PoolClient } from 'pg';
import { pool } from '../../config/database';
import { diskSpace, pauseBelow, type DiskSpace } from '../diskSpace';

const TABLE = 'netflow_sessions';
/** The table from before 1.3, once it's a partition. */
export const OLD = 'netflow_sessions_old';
/** Rows no other partition is for: a date far off, or a day whose partition couldn't be made. */
export const STRAY = 'netflow_sessions_default';
const CHECK = 'netflow_sessions_old_check';

const DAY = 86_400_000;
const GB = 1024 ** 3;
/** Partitions are made this far ahead, so a day without upkeep loses nothing. */
const DAYS_AHEAD = 7;
/** One process at a time does the upkeep: a rolling update runs two for a moment. */
const UPKEEP_LOCK = `hashtext('mtm_session_partitions')`;
/** A lock not given in this time is given up, as everything behind it waits too. */
const LOCK_MS = 5_000;

export interface Range { from: number; to: number }
export interface Partition { name: string; from: number | null; to: number | null }

/** Days in a partition: one, or more when sessions are kept so long that days would make hundreds. */
export function partitionDays(retentionDays: number): number {
  return retentionDays <= 31 ? 1 : retentionDays <= 180 ? 7 : 30;
}

const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;

/** The partitions missing for [from, to): gaps between the ones there are, cut every `days` days. */
export function missingPartitions(existing: Range[], from: number, to: number, days: number): Range[] {
  const out: Range[] = [];
  const step = days * DAY;
  let at = dayStart(from);
  // Up to the next one there is, or past `to`, whichever comes first.
  const fill = (next: number) => {
    while (at < Math.min(next, to)) {
      out.push({ from: at, to: Math.min((Math.floor(at / step) + 1) * step, next) });
      at = out[out.length - 1].to;
    }
  };
  for (const r of [...existing].sort((x, y) => x.from - y.from)) {
    fill(r.from);
    at = Math.max(at, r.to);
  }
  fill(Infinity);
  return out;
}

/**
 * Whether there's room to start a table per day. Until the old table goes, a
 * retention's worth of sessions is recorded next to it instead of in the
 * space its deleted rows leave, so it takes up to as much again.
 */
export function roomToChangeOver(t: { bytes: number; rows: number }, disk: DiskSpace | null, sameDisk: boolean): boolean {
  if (t.bytes < GB / 4) return true;
  // The database's disk isn't one MikroMan can see.
  if (!disk || !sameDisk) return t.bytes < GB;
  // What its rows need: less than the table when most of it is empty space.
  const need = t.rows > 0 ? Math.min(t.bytes, t.rows * 600) : t.bytes;
  return disk.free - need >= pauseBelow(disk.total) * 1.5;
}

/** In the standard install the database is on MikroMan's own disk (see diskSpace). */
function databaseOnOurDisk(): boolean {
  try { return !process.env.KUBERNETES_SERVICE_HOST && new URL(process.env.DATABASE_URL ?? '').hostname === 'postgres'; } catch { return false; }
}

const isoUtc = (ms: number) => new Date(ms).toISOString();
/** As a literal: bounds in DDL can't be parameters. */
const literal = (ms: number) => `'${isoUtc(ms)}'`;
const partitionName = (r: Range) => `${TABLE}_${isoUtc(r.from).slice(0, 10).replace(/-/g, '')}`;

async function byDay(client: PoolClient): Promise<boolean> {
  return (await client.query<{ k: string }>(`SELECT relkind AS k FROM pg_class WHERE oid = '${TABLE}'::regclass`)).rows[0]?.k === 'p';
}

export async function sessionPartitions(client: Pick<PoolClient, 'query'> = pool as unknown as PoolClient): Promise<Partition[]> {
  const r = await client.query<{ name: string; from: Date | null; to: Date | null }>(
    `SELECT c.relname AS name,
            (regexp_match(b, 'FROM \\(''([^'']+)''\\)'))[1]::timestamptz AS "from",
            (regexp_match(b, 'TO \\(''([^'']+)''\\)'))[1]::timestamptz AS "to"
       FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      CROSS JOIN LATERAL pg_get_expr(c.relpartbound, c.oid) b
      WHERE i.inhparent = '${TABLE}'::regclass ORDER BY 1`);
  return r.rows.map((x) => ({ name: x.name, from: x.from?.getTime() ?? null, to: x.to?.getTime() ?? null }));
}

/** Days sessions are kept; null when they're never deleted. */
async function retentionDays(client: PoolClient): Promise<number | null> {
  const r = await client.query<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'retention_sessions_days'`);
  const days = Number(r.rows[0]?.value ?? 3);
  return Number.isFinite(days) && days > 0 ? days : null;
}

/** In a transaction that gives up, changing nothing, rather than hold everyone else up. */
async function briefly<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL lock_timeout = ${LOCK_MS}`);
    // No step here reads much. One that turns out to is stopped.
    await client.query(`SET LOCAL statement_timeout = 30000`);
    const out = await fn();
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}

/**
 * Lock the log against everyone, for the rest of the transaction. `devices`
 * comes first, as in deleting a device, which goes on to delete its sessions;
 * the new table's foreign key needs it.
 */
export async function lockSessions(client: PoolClient): Promise<void> {
  await client.query('LOCK TABLE devices IN SHARE ROW EXCLUSIVE MODE');
  await client.query(`LOCK TABLE ${TABLE} IN ACCESS EXCLUSIVE MODE`);
}

async function addPartition(client: PoolClient, r: Range): Promise<void> {
  const name = partitionName(r);
  await client.query('LOCK TABLE devices IN SHARE ROW EXCLUSIVE MODE');
  await client.query(`LOCK TABLE ONLY ${TABLE} IN SHARE UPDATE EXCLUSIVE MODE`);
  await client.query(`LOCK TABLE ${STRAY} IN ACCESS EXCLUSIVE MODE`);
  await client.query(`CREATE TABLE ${name} (LIKE ${TABLE} INCLUDING DEFAULTS, PRIMARY KEY (id))`);
  // Recorded before there was a partition for them.
  await client.query(
    `WITH moved AS (DELETE FROM ${STRAY} WHERE ended_at >= $1 AND ended_at < $2 RETURNING *) INSERT INTO ${name} SELECT * FROM moved`,
    [isoUtc(r.from), isoUtc(r.to)]);
  // Attaching adds the indexes and the foreign key.
  await client.query(`ALTER TABLE ${TABLE} ATTACH PARTITION ${name} FOR VALUES FROM (${literal(r.from)}) TO (${literal(r.to)})`);
}

async function missing(client: PoolClient, from: number): Promise<Range[]> {
  const existing = (await sessionPartitions(client)).filter((p) => p.to !== null).map((p) => ({ from: p.from ?? -Infinity, to: p.to! }));
  return missingPartitions(existing, from, Date.now() + DAYS_AHEAD * DAY, partitionDays(await retentionDays(client) ?? 3650));
}

/**
 * Put a partitioned table in the plain one's place, in the caller's
 * transaction and under lockSessions. The plain table becomes the partition
 * for everything before `boundary`, or is dropped when it's empty (null).
 */
async function changeOver(client: PoolClient, boundary: number | null): Promise<void> {
  const indexes = (await client.query<{ name: string; def: string; pk: boolean }>(
    `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def, i.indisprimary AS pk
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = '${TABLE}'::regclass`)).rows;
  const seq = (await client.query<{ s: string }>(`SELECT pg_get_serial_sequence('${TABLE}', 'id') AS s`)).rows[0].s;

  await client.query(`ALTER TABLE ${TABLE} RENAME TO ${OLD}`);
  for (const i of indexes) await client.query(`ALTER INDEX ${i.name} RENAME TO ${i.name}_old`);
  await client.query(`CREATE TABLE ${TABLE} (LIKE ${OLD} INCLUDING DEFAULTS) PARTITION BY RANGE (ended_at)`);
  await client.query(`ALTER SEQUENCE ${seq} OWNED BY ${TABLE}.id`);
  await client.query(`ALTER TABLE ${TABLE} ADD FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE`);
  // The old table's own definitions, so it has every index the new one asks
  // for and none is built. Ids are unique within each partition only: a key
  // over all of them would have to hold ended_at, and the old table has no
  // such index. They come from one sequence.
  for (const i of indexes) if (!i.pk) await client.query(i.def);

  if (boundary === null) await client.query(`DROP TABLE ${OLD}`);
  else {
    await client.query(`ALTER TABLE ${TABLE} ATTACH PARTITION ${OLD} FOR VALUES FROM (MINVALUE) TO (${literal(boundary)})`);
    await client.query(`ALTER TABLE ${OLD} DROP CONSTRAINT ${CHECK}`);
  }
  await client.query(`CREATE TABLE ${STRAY} PARTITION OF ${TABLE} DEFAULT`);
  await client.query(`ALTER TABLE ${STRAY} ADD PRIMARY KEY (id)`);
  for (const r of await missing(client, Date.now() - DAY)) await addPartition(client, r);
}

/**
 * After the log was emptied (Clear, or a restore about to fill it), under
 * lockSessions: change a plain table over, as there's nothing to wait for, and
 * have a partition for every day that's kept from `from` on.
 */
export async function renewEmptySessions(client: PoolClient, from?: number): Promise<void> {
  if (!await byDay(client)) await changeOver(client, null);
  else if ((await sessionPartitions(client)).some((p) => p.name === OLD)) await client.query(`DROP TABLE ${OLD}`);
  for (const r of await missing(client, from ?? Date.now() - DAY)) await addPartition(client, r);
}

/** The first day a restored log needs a partition for. */
export async function firstKeptDay(client: PoolClient): Promise<number> {
  return Date.now() - ((await retentionDays(client) ?? 30) + 1) * DAY;
}

/**
 * Do the upkeep unless another process is at it. Two change-overs at once
 * would end with the second's CHECK on the table the first had finished, which
 * then refuses every session after that date.
 */
async function alone(client: PoolClient, fn: () => Promise<void>): Promise<boolean> {
  const got = (await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(${UPKEEP_LOCK}) AS ok`)).rows[0].ok;
  if (!got) return false;
  try { await fn(); } finally {
    // A connection that's gone has let go of it already.
    await client.query(`SELECT pg_advisory_unlock(${UPKEEP_LOCK})`).catch(() => undefined);
  }
  return true;
}

/** Partitions for the days to come, one transaction each. */
async function addMissing(client: PoolClient): Promise<void> {
  for (const r of await missing(client, Date.now() - DAY)) {
    await briefly(client, () => addPartition(client, r));
  }
}

/**
 * With the migrations: an empty log (every new install) is changed over at
 * once, and one that is kept by day gets its next days. A plain table with
 * rows waits for maintainSessions, in the background. Never stops the start.
 */
export async function prepareSessions(client: PoolClient): Promise<void> {
  try {
    await alone(client, () => prepare(client));
  } catch (e) {
    console.warn('[Sessions] Preparing the session log:', (e as Error).message);
  }
}

async function prepare(client: PoolClient): Promise<void> {
  if (!await byDay(client)) {
    // Left by a change-over that was cut off: sessions past its date would be refused.
    await briefly(client, () => client.query(`ALTER TABLE ${TABLE} DROP CONSTRAINT IF EXISTS ${CHECK}`));
    await briefly(client, async () => {
      // Finding no row in a big table of deleted ones takes long: then it isn't empty enough.
      await client.query(`SET LOCAL statement_timeout = 3000`);
      const any = async () => (await client.query(`SELECT 1 FROM ${TABLE} LIMIT 1`)).rows.length > 0;
      if (await any()) return;
      await lockSessions(client);
      if (!await any()) await changeOver(client, null);
    });
  } else await addMissing(client);
}

// ─── Upkeep, in the background ───────────────────────────────────────────────

/** Why a table from before 1.3 isn't kept by day yet; null once it is. */
export type Waiting = 'no-room' | 'working' | null;
let waiting: Waiting = null;
let running: Promise<void> | null = null;
/** The change-over in progress, and the connection it's on. */
interface Conversion { stop: boolean; pid: number | null; done: Promise<void> }
let converting: Conversion | null = null;

const isLockTimeout = (e: unknown) => (e as { code?: string })?.code === '55P03';

/** Try for up to half an hour: a search may run two minutes, a backup longer. */
async function whenFree(stopped: () => boolean, fn: () => Promise<void>): Promise<void> {
  for (let i = 0; ; i++) {
    if (stopped()) throw new Error('stopped');
    try { return await fn(); } catch (e) {
      if (!isLockTimeout(e) || i >= 90) throw e;
      await new Promise((r) => { setTimeout(r, 15_000).unref(); });
    }
  }
}

/**
 * Change a table that holds rows over (see the top of this file). Killed at
 * any point, it leaves the plain table, at worst with the CHECK, which the
 * next start takes off.
 */
async function convert(client: PoolClient, state: Conversion): Promise<void> {
  const stopped = () => state.stop;
  // At least a whole day away, to have finished well before a session can end after it.
  const boundary = dayStart(Date.now()) + 2 * DAY;
  // A router with its clock ahead, before MikroMan corrected for that (#671):
  // when the row was written is the nearest to when it really ended.
  for (;;) {
    const r = await client.query(
      `UPDATE ${TABLE} SET ended_at = COALESCE(updated_at, NOW()), started_at = LEAST(started_at, COALESCE(updated_at, NOW()))
        WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${TABLE} WHERE ended_at >= $1 LIMIT 20000))`, [isoUtc(boundary)]);
    if (!r.rowCount) break;
    if (stopped()) return;
  }
  const started = Date.now();
  await whenFree(stopped, () => briefly(client, async () => {
    await client.query(`ALTER TABLE ${TABLE} DROP CONSTRAINT IF EXISTS ${CHECK}`);
    await client.query(`ALTER TABLE ${TABLE} ADD CONSTRAINT ${CHECK} CHECK (ended_at < ${literal(boundary)}) NOT VALID`);
  }));
  try {
    state.pid = (client as unknown as { processID?: number }).processID ?? null;
    if (stopped()) return;
    // Reads the whole table, without holding up anyone who reads or writes it.
    await client.query(`SET statement_timeout = ${12 * 3_600_000}`);
    await client.query(`ALTER TABLE ${TABLE} VALIDATE CONSTRAINT ${CHECK}`);
    state.pid = null;
    await client.query('RESET statement_timeout');
    await whenFree(stopped, () => briefly(client, async () => {
      await lockSessions(client);
      await changeOver(client, boundary);
    }));
    console.log(`[Sessions] The session log is kept by day from now on (checked in ${Math.round((Date.now() - started) / 1000)} s)`);
  } finally {
    state.pid = null;
    await client.query('RESET statement_timeout').catch(() => undefined);
    if (!await byDay(client).catch(() => true)) {
      await whenFree(() => false, () => briefly(client, async () => { await client.query(`ALTER TABLE ${TABLE} DROP CONSTRAINT IF EXISTS ${CHECK}`); }))
        .catch((e) => console.error('[Sessions] Undoing an unfinished change of the session log:', (e as Error).message));
    }
  }
}

/** Stop a change-over that is still checking the table, and wait until it has. It starts again at the next upkeep. */
export async function stopConversion(): Promise<void> {
  const c = converting;
  if (!c) return;
  c.stop = true;
  if (c.pid) await pool.query('SELECT pg_cancel_backend($1)', [c.pid]).catch(() => undefined);
  await c.done;
}

/** Drop the partitions whose every session is past its retention. */
async function dropExpired(client: PoolClient, days: number): Promise<void> {
  const cutoff = Date.now() - days * DAY;
  for (const p of await sessionPartitions(client)) {
    if (p.to === null || p.to > cutoff) continue;
    const bytes = await briefly(client, async () => {
      await client.query(`LOCK TABLE ONLY ${TABLE} IN ACCESS EXCLUSIVE MODE`);
      const r = await client.query<{ b: string }>(`SELECT pg_total_relation_size('${p.name}') AS b`);
      await client.query(`DROP TABLE ${p.name}`);
      return Number(r.rows[0].b);
    });
    if (bytes > 1024 ** 2) console.log(`[Sessions] Dropped ${p.name}, past ${days} days: ${(bytes / GB).toFixed(2)} GB freed`);
  }
}

async function upkeep(): Promise<void> {
  const client = await pool.connect();
  let broken = false;
  try {
    await alone(client, () => upkeepOn(client));
  } catch (e) {
    // Tried again within the hour; there are days of partitions ahead.
    broken = !isLockTimeout(e);
    console.warn('[Sessions] Upkeep of the session log:', (e as Error).message);
  } finally {
    client.release(broken);
  }
}

async function upkeepOn(client: PoolClient): Promise<void> {
  if (!await byDay(client)) {
    const [t] = (await client.query<{ bytes: string; rows: string }>(
      `SELECT pg_total_relation_size(oid) AS bytes, GREATEST(reltuples, 0)::bigint AS rows FROM pg_class WHERE oid = '${TABLE}'::regclass`)).rows;
    if (!roomToChangeOver({ bytes: Number(t.bytes), rows: Number(t.rows) }, await diskSpace(), databaseOnOurDisk())) {
      if (waiting !== 'no-room') console.log("[Sessions] Can't see enough free disk space to keep the session log by day; it stays one table until it is cleared or there is more room");
      waiting = 'no-room';
      return;
    }
    waiting = 'working';
    const state: Conversion = { stop: false, pid: null, done: Promise.resolve() };
    converting = state;
    const work = convert(client, state);
    state.done = work.catch(() => undefined);
    try { await work; } catch (e) { if (!state.stop) throw e; } finally { converting = null; }
    if (!await byDay(client)) return;
  }
  waiting = null;
  await addMissing(client);
  const days = await retentionDays(client);
  if (days !== null) await dropExpired(client, days);
}

/** Hourly, and after a start: change an old table over, add the days to come, drop the days past. */
export function maintainSessions(): Promise<void> {
  running ??= upkeep().catch((e) => console.warn('[Sessions] Upkeep of the session log:', (e as Error).message)).finally(() => { running = null; });
  return running;
}

/**
 * Where old rows still have to be deleted one by one: the table from before
 * 1.3, and the strays. Days are dropped whole. Each is a single table: row
 * addresses (ctid) repeat between partitions.
 */
export async function sessionTablesToPrune(): Promise<string[]> {
  const parts = await sessionPartitions();
  return parts.length ? parts.map((p) => p.name).filter((n) => n === OLD || n === STRAY) : [TABLE];
}

/** For the Storage card: kept by day yet, and how long the table from before 1.3 stays. */
export async function sessionStorage(): Promise<{ byDay: boolean; waiting: Waiting; oldUntil: string | null }> {
  const parts = await sessionPartitions();
  if (!parts.length) return { byDay: false, waiting, oldUntil: null };
  const old = parts.find((p) => p.name === OLD)?.to;
  const client = await pool.connect();
  try {
    const days = await retentionDays(client);
    return { byDay: true, waiting: null, oldUntil: old && days !== null ? isoUtc(old + days * DAY) : null };
  } finally { client.release(); }
}
