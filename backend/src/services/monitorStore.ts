/** Monitored targets in the database (#708): reading them, their state, and the history shown. */
import type { PoolClient } from 'pg';
import { query, queryOne, transaction } from '../config/database';
import { currentIpOrder } from '../utils/clientPorts';
import { MONITOR_LIMITS } from '../utils/monitorTargets';
import {
  NEW_STATE, uptimePercent, type AlertState, type MonitorReason, type MonitorStatus, type PeriodStart, type TargetState, type Via,
} from '../utils/monitorState';
import type { NetDevice } from '../utils/monitorVantage';

export interface MonitorTarget {
  id: number;
  nodeId: number | null;
  clientMac: string | null;
  siteId: number | null;
  siteJumped: boolean;
  intervalSec: number;
  failThreshold: number;
  /** A node's name and address; a client's come from clientAddresses(). */
  name: string;
  nodeAddress: string | null;
  /** Changes when its settings or address do: then it's due at once. */
  version: string;
  state: TargetState;
}

export interface StateRow {
  state: MonitorStatus | null; reason: MonitorReason | null; behind_device_id: number | null; address: string | null;
  last_checked_at: Date | null; last_ok_at: Date | null; latency_ms: number | null; failures: number | null; failing_since: Date | null;
  via: Via | null; via_device_id: number | null; alert_state: AlertState;
}

function toState(r: StateRow): TargetState {
  if (r.state === null) return { ...NEW_STATE };
  return {
    state: r.state, reason: r.reason, behindDeviceId: r.behind_device_id, address: r.address, lastCheckedAt: r.last_checked_at,
    lastOkAt: r.last_ok_at, latencyMs: r.latency_ms, failures: r.failures ?? 0, failingSince: r.failing_since,
    via: r.via, viaDeviceId: r.via_device_id, alertState: r.alert_state,
  };
}

/** Every target switched on, up to the limit, with where it stands. */
export async function loadTargets(): Promise<MonitorTarget[]> {
  const rows = await query<StateRow & {
    id: number; node_id: number | null; client_mac: string | null; site: number | null; site_jumped: boolean;
    interval_sec: number; fail_threshold: number; updated_at: Date; node_name: string | null; node_address: string | null;
  }>(
    `SELECT t.id, t.node_id, t.client_mac, t.interval_sec, t.fail_threshold, t.updated_at,
            s.id AS site, (s.default_jump_host_id IS NOT NULL) AS site_jumped,
            n.name AS node_name, n.address AS node_address,
            st.state, st.reason, st.behind_device_id, st.address, st.last_checked_at, st.last_ok_at, st.latency_ms,
            st.failures, st.failing_since, st.via, st.via_device_id, st.alert_state
       FROM monitor_targets t
       LEFT JOIN topology_nodes n ON n.id = t.node_id
       LEFT JOIN sites s ON s.id = CASE WHEN t.node_id IS NULL THEN t.site_id ELSE n.site_id END
       LEFT JOIN monitor_state st ON st.target_id = t.id
      WHERE t.enabled AND t.check_type = 'icmp'
      ORDER BY t.id LIMIT $1`, [MONITOR_LIMITS.maxTargets]);
  return rows.map((r) => ({
    id: r.id, nodeId: r.node_id, clientMac: r.client_mac, siteId: r.site, siteJumped: !!r.site_jumped,
    intervalSec: r.interval_sec, failThreshold: r.fail_threshold,
    name: r.node_name ?? r.client_mac ?? '', nodeAddress: r.node_address?.trim() || null,
    version: `${r.updated_at.getTime()} ${r.node_address ?? ''}`, state: toState(r),
  }));
}

export interface ClientAddress { address: string | null; taken: boolean; name: string }

/**
 * Each monitored client's address now, by its MAC within its site (#708), and
 * its name. `taken`: another client in the site has that address since, so it
 * isn't this one's any more: the other was confirmed on it later, and this one
 * is offline or hasn't been confirmed on it for ten minutes. (Two at once is
 * a shared address, VRRP say, and is left alone.)
 */
export async function clientAddresses(): Promise<Map<number, ClientAddress>> {
  const rows = await query<{ id: number; address: string | null; taken: boolean; name: string }>(
    `WITH seen AS MATERIALIZED (
       SELECT t.id, t.site_id, t.client_mac AS mac, c.hostname, c.custom_name, c.ip_address, c.ip_seen_at, c.active, c.last_seen,
              ROW_NUMBER() OVER (PARTITION BY t.id ORDER BY (COALESCE(c.ip_address, '') = ''), ${currentIpOrder('c', 'd')}) AS pick,
              bool_or(COALESCE(c.active, FALSE)) OVER (PARTITION BY t.id) AS live
         FROM monitor_targets t
         JOIN clients c ON c.mac_address IN (t.client_mac, UPPER(t.client_mac))
         JOIN devices d ON d.id = c.device_id AND d.site_id IS NOT DISTINCT FROM t.site_id
        WHERE t.enabled AND t.client_mac IS NOT NULL
     ), best AS MATERIALIZED (
       SELECT * FROM seen WHERE pick = 1 AND COALESCE(ip_address, '') <> ''
     ), lost AS (
       SELECT DISTINCT b.id
         FROM best b
         JOIN clients o ON o.ip_address = b.ip_address AND LOWER(o.mac_address) <> b.mac
         JOIN devices od ON od.id = o.device_id AND od.site_id IS NOT DISTINCT FROM b.site_id
        WHERE o.ip_seen_at IS NOT NULL
          AND (b.ip_seen_at IS NULL OR o.ip_seen_at > b.ip_seen_at + CASE WHEN b.live THEN INTERVAL '10 minutes' ELSE INTERVAL '0' END)
     ), names AS (
       SELECT id, COALESCE(
                (array_agg(custom_name ORDER BY last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(custom_name, '') <> ''))[1],
                (array_agg(hostname ORDER BY active DESC, last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(hostname, '') <> ''))[1]) AS name
         FROM seen GROUP BY id
     )
     SELECT t.id, b.ip_address AS address, (l.id IS NOT NULL) AS taken, COALESCE(n.name, t.client_mac) AS name
       FROM monitor_targets t
       LEFT JOIN best b ON b.id = t.id LEFT JOIN lost l ON l.id = t.id LEFT JOIN names n ON n.id = t.id
      WHERE t.enabled AND t.client_mac IS NOT NULL`);
  return new Map(rows.map((r) => [r.id, { address: r.address, taken: r.taken, name: r.name }]));
}

/** Every managed device as the choice of where to ping from sees it. */
export async function loadNetDevices(): Promise<NetDevice[]> {
  const rows = await query<{
    id: number; site_id: number | null; device_type: string | null; status: string; ssh_only: boolean | null; jump_host_id: number | null; nets: unknown;
  }>(`SELECT id, site_id, device_type, status, ssh_only, jump_host_id, ip_addresses_jsonb AS nets FROM devices WHERE status <> 'disabled'`);
  return rows.map((r) => ({
    id: r.id, siteId: r.site_id, type: r.device_type, online: r.status === 'online', sshOnly: !!r.ssh_only, jumped: r.jump_host_id !== null,
    networks: Array.isArray(r.nets)
      ? (r.nets as { address?: unknown }[]).map((n) => n?.address).filter((a): a is string => typeof a === 'string' && a.includes('/'))
      : [],
  }));
}

export interface RoundResult {
  id: number;
  next: TargetState;
  periods: PeriodStart[];
  /** A ping that says something about the target: answered, and how fast. */
  sample: { answered: boolean; latencyMs: number | null } | null;
}

const BUCKET_MS = 15 * 60_000;

/**
 * Store a round. Returns the targets it was stored for: one switched off or
 * deleted while it was being pinged is left alone.
 */
export async function saveRound(results: RoundResult[], now: Date): Promise<Set<number>> {
  if (results.length === 0) return new Set();
  return transaction(async (c) => {
    const live = new Set((await c.query<{ id: number }>(
      `SELECT id FROM monitor_targets WHERE id = ANY($1::int[]) AND enabled ORDER BY id FOR SHARE`, [results.map((r) => r.id)])).rows.map((r) => r.id));
    const kept = results.filter((r) => live.has(r.id));
    if (kept.length === 0) return live;
    const col = <T>(f: (r: RoundResult) => T) => kept.map(f);
    await c.query(
      `INSERT INTO monitor_state (target_id, state, reason, behind_device_id, address, last_checked_at, last_ok_at, latency_ms,
                                  failures, failing_since, via, via_device_id, alert_state)
       SELECT u.id, u.state, u.reason, bd.id, u.address, u.checked, u.ok, u.latency, u.failures, u.since, u.via, vd.id, u.alert
         FROM unnest($1::int[], $2::text[], $3::text[], $4::int[], $5::text[], $6::timestamptz[], $7::timestamptz[], $8::real[],
                     $9::int[], $10::timestamptz[], $11::text[], $12::int[], $13::text[])
              AS u(id, state, reason, behind, address, checked, ok, latency, failures, since, via, via_device, alert)
         -- A device deleted meanwhile is left out rather than failing the round.
         LEFT JOIN devices bd ON bd.id = u.behind LEFT JOIN devices vd ON vd.id = u.via_device
       ON CONFLICT (target_id) DO UPDATE SET
         state = EXCLUDED.state, reason = EXCLUDED.reason, behind_device_id = EXCLUDED.behind_device_id, address = EXCLUDED.address,
         last_checked_at = EXCLUDED.last_checked_at, last_ok_at = EXCLUDED.last_ok_at, latency_ms = EXCLUDED.latency_ms,
         failures = EXCLUDED.failures, failing_since = EXCLUDED.failing_since, via = EXCLUDED.via,
         via_device_id = EXCLUDED.via_device_id, alert_state = EXCLUDED.alert_state`,
      [col((r) => r.id), col((r) => r.next.state), col((r) => r.next.reason), col((r) => r.next.behindDeviceId), col((r) => r.next.address),
        col((r) => r.next.lastCheckedAt), col((r) => r.next.lastOkAt), col((r) => r.next.latencyMs), col((r) => r.next.failures),
        col((r) => r.next.failingSince), col((r) => r.next.via), col((r) => r.next.viaDeviceId), col((r) => r.next.alertState)]);

    const pinged = kept.filter((r) => r.sample);
    if (pinged.length) {
      await c.query(
        `INSERT INTO monitor_samples AS m (target_id, bucket, sent, answered, latency_sum, latency_min, latency_max)
         SELECT u.id, $4, 1, u.answered, COALESCE(u.latency, 0), u.latency, u.latency
           FROM unnest($1::int[], $2::int[], $3::real[]) AS u(id, answered, latency)
         ON CONFLICT (target_id, bucket) DO UPDATE SET
           sent = m.sent + 1, answered = m.answered + EXCLUDED.answered, latency_sum = m.latency_sum + EXCLUDED.latency_sum,
           latency_min = LEAST(m.latency_min, EXCLUDED.latency_min), latency_max = GREATEST(m.latency_max, EXCLUDED.latency_max)`,
        // An answer whose time ping didn't say isn't counted: it would pull the average down.
        [pinged.map((r) => r.id), pinged.map((r) => Number(r.sample!.answered && r.sample!.latencyMs !== null)),
          pinged.map((r) => r.sample!.latencyMs), new Date(Math.floor(now.getTime() / BUCKET_MS) * BUCKET_MS)]);
    }
    for (const r of kept) if (r.periods.length) await savePeriods(c, r.id, r.periods);
    return live;
  });
}

/** Each period ends the one before it. */
async function savePeriods(c: PoolClient, targetId: number, periods: PeriodStart[]): Promise<void> {
  for (const p of periods) {
    const closed = (await c.query<{ ended_at: Date }>(
      `UPDATE monitor_periods SET ended_at = GREATEST(started_at, $2) WHERE target_id = $1 AND ended_at IS NULL RETURNING ended_at`,
      [targetId, p.at])).rows[0];
    await c.query(`INSERT INTO monitor_periods (target_id, state, reason, started_at) VALUES ($1, $2, $3, $4)`,
      [targetId, p.state, p.reason, closed?.ended_at ?? p.at]);
  }
}

/** Stop a target's clock: switched off, its history stays and its state starts afresh next time. */
export async function endTarget(c: PoolClient, targetId: number): Promise<void> {
  await c.query(`DELETE FROM monitor_state WHERE target_id = $1`, [targetId]);
  await c.query(`UPDATE monitor_periods SET ended_at = GREATEST(started_at, NOW()) WHERE target_id = $1 AND ended_at IS NULL`, [targetId]);
}

export interface Uptime { day: number | null; week: number | null; month: number | null }

/** Uptime over the last day, week and 30 days, per target. Unknown time isn't counted either way. */
export async function uptimes(targetIds: number[]): Promise<Map<number, Uptime>> {
  if (targetIds.length === 0) return new Map();
  const part = (state: string, days: number) =>
    `COALESCE(SUM(EXTRACT(EPOCH FROM COALESCE(ended_at, NOW()) - GREATEST(started_at, NOW() - INTERVAL '${days} days')))
       FILTER (WHERE state = '${state}' AND COALESCE(ended_at, NOW()) > NOW() - INTERVAL '${days} days'), 0)::float8`;
  const rows = await query<Record<'target_id' | 'up1' | 'down1' | 'up7' | 'down7' | 'up30' | 'down30', number>>(
    `SELECT target_id, ${part('online', 1)} AS up1, ${part('offline', 1)} AS down1, ${part('online', 7)} AS up7, ${part('offline', 7)} AS down7,
            ${part('online', 30)} AS up30, ${part('offline', 30)} AS down30
       FROM monitor_periods
      WHERE target_id = ANY($1::int[]) AND (ended_at IS NULL OR ended_at > NOW() - INTERVAL '30 days')
      GROUP BY target_id`, [targetIds]);
  return new Map(rows.map((r) => [r.target_id, {
    day: uptimePercent(r.up1, r.down1), week: uptimePercent(r.up7, r.down7), month: uptimePercent(r.up30, r.down30),
  }]));
}

export const HISTORY_DAYS = { '24h': 1, '7d': 7, '30d': 30 } as const;
export type HistoryRange = keyof typeof HISTORY_DAYS;
const MAX_PERIODS = 200;

/** What happened over a range: the latest periods, and latency in steps that suit it. */
export async function history(targetId: number, range: HistoryRange) {
  const days = HISTORY_DAYS[range];
  const stepSec = days === 1 ? 900 : days === 7 ? 3600 : 4 * 3600;
  const [periods, samples, first] = await Promise.all([
    query<{ state: MonitorStatus; reason: MonitorReason | null; started_at: Date; ended_at: Date | null }>(
      `SELECT state, reason, started_at, ended_at FROM monitor_periods
        WHERE target_id = $1 AND (ended_at IS NULL OR ended_at > NOW() - make_interval(days => $2))
        ORDER BY started_at DESC, id DESC LIMIT ${MAX_PERIODS}`, [targetId, days]),
    query<{ time: Date; avg_ms: number | null; max_ms: number | null }>(
      `SELECT to_timestamp(floor(extract(epoch FROM bucket) / $3) * $3) AS time,
              (SUM(latency_sum) / NULLIF(SUM(answered), 0))::float8 AS avg_ms, MAX(latency_max)::float8 AS max_ms
         FROM monitor_samples WHERE target_id = $1 AND bucket > NOW() - make_interval(days => $2)
        GROUP BY 1 ORDER BY 1`, [targetId, days, stepSec]),
    queryOne<{ since: Date | null }>(`SELECT MIN(started_at) AS since FROM monitor_periods WHERE target_id = $1`, [targetId]),
  ]);
  return { range, since: first?.since ?? null, periods, samples };
}
