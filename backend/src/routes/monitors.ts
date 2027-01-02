/**
 * Ping monitoring (#708): nodes on the map and clients.
 *
 * Seen by whoever sees the node or the client; changed by an operator of its
 * site. What is pinged is the node's own address or the client's current one,
 * never an address from the request.
 */
import { Router, type Request, type Response } from 'express';
import type { PoolClient } from 'pg';
import { query, queryOne, transaction } from '../config/database';
import { isSiteScoped, requireAuth, requireWrite } from '../middleware/auth';
import { activeSite, writableScope } from '../middleware/site';
import { endTarget, history, HISTORY_DAYS, uptimes, type HistoryRange, type StateRow } from '../services/monitorStore';
import { monitorAddressRefusal } from '../utils/monitorAccess';
import { MONITOR_LIMITS, parseMonitorInput } from '../utils/monitorTargets';
import { normalizeMac } from '../utils/fit';
import { roleAtLeast, roleInSite, strictId } from '../utils/siteAccess';
import { siteList, siteScopeByDevice, type SiteScope } from '../utils/siteScope';

const router = Router();
router.use(requireAuth);

interface TargetRow extends StateRow {
  id: number; check_type: string; enabled: boolean; interval_sec: number; fail_threshold: number;
  node_id: number | null; client_mac: string | null; site_id: number | null; site_name: string | null;
  name: string; behind_name: string | null; behind_site: number | null;
}

/** Targets with their name and state; `where` is on `t` (the target) and `site` (its site's id). */
function targetsSql(where: string): string {
  return `SELECT * FROM (
    SELECT t.id, t.check_type, t.enabled, t.interval_sec, t.fail_threshold, t.node_id, t.client_mac,
           s.id AS site_id, s.name AS site_name,
           COALESCE(n.name, cn.custom_name, cn.hostname, t.client_mac) AS name,
           COALESCE(st.state, 'unknown') AS state, st.reason, st.behind_device_id, bd.name AS behind_name, bd.site_id AS behind_site,
           -- The address it was last pinged at says nothing once it isn't the target's.
           CASE WHEN st.reason IN ('no_address', 'address_moved', 'not_resolved') THEN NULL ELSE st.address END AS address,
           st.last_checked_at, st.last_ok_at, st.latency_ms, COALESCE(st.failures, 0) AS failures, st.failing_since,
           st.via, st.via_device_id, st.alert_state
      FROM monitor_targets t
      LEFT JOIN topology_nodes n ON n.id = t.node_id
      LEFT JOIN sites s ON s.id = CASE WHEN t.node_id IS NULL THEN t.site_id ELSE n.site_id END
      LEFT JOIN monitor_state st ON st.target_id = t.id
      LEFT JOIN devices bd ON bd.id = st.behind_device_id
      LEFT JOIN LATERAL (
        SELECT (array_agg(c.custom_name ORDER BY c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.custom_name, '') <> ''))[1] AS custom_name,
               (array_agg(c.hostname ORDER BY c.active DESC, c.last_seen DESC NULLS LAST) FILTER (WHERE COALESCE(c.hostname, '') <> ''))[1] AS hostname
          FROM clients c JOIN devices d ON d.id = c.device_id
         WHERE c.mac_address IN (t.client_mac, UPPER(t.client_mac)) AND d.site_id IS NOT DISTINCT FROM t.site_id
      ) cn ON t.client_mac IS NOT NULL
  ) m WHERE ${where}`;
}

/** As sent: what it is behind is named only to someone who can see that device. */
function toJson(r: TargetRow, req: Request) {
  const seesBehind = r.behind_device_id !== null && !!req.user && roleInSite(req.user, r.behind_site) !== null;
  return {
    id: r.id, check_type: r.check_type, enabled: r.enabled, interval_sec: r.interval_sec, fail_threshold: r.fail_threshold,
    node_id: r.node_id, client_mac: r.client_mac, site_id: r.site_id, site_name: r.site_name, name: r.name,
    state: r.state, reason: r.reason, behind: seesBehind ? { id: r.behind_device_id, name: r.behind_name } : null,
    address: r.address, last_checked_at: r.last_checked_at, last_ok_at: r.last_ok_at, latency_ms: r.latency_ms,
    failures: r.failures, failing_since: r.failing_since,
  };
}

const LIMITS = { interval_sec: MONITOR_LIMITS.intervalSec, fail_threshold: MONITOR_LIMITS.failThreshold, max_targets: MONITOR_LIMITS.maxTargets };

// GET /api/monitors — everything monitored in the sites in view
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const rows = await query<TargetRow>(
    `${targetsSql(`m.enabled ${sites ? 'AND m.site_id = ANY($1::int[])' : ''}`)}
     ORDER BY CASE m.state WHEN 'offline' THEN 0 WHEN 'unknown' THEN 1 ELSE 2 END, LOWER(m.name), m.id`, sites ? [sites] : []);
  const up = await uptimes(rows.map((r) => r.id));
  res.json({ monitors: rows.map((r) => ({ ...toJson(r, req), uptime: up.get(r.id) ?? null })), limits: LIMITS });
});

type Subject = { kind: 'node'; id: number; siteId: number | null; address: string | null } | { kind: 'client'; mac: string; siteId: number | null };

async function nodeSubject(req: Request, res: Response, write: boolean): Promise<Subject | null> {
  const id = strictId(req.params.id);
  const node = id === null ? null
    : await queryOne<{ id: number; site_id: number | null; address: string | null }>(`SELECT id, site_id, address FROM topology_nodes WHERE id = $1`, [id]);
  if (!node || !req.user || !roleAtLeast(roleInSite(req.user, node.site_id), write ? 'operator' : 'viewer')) {
    res.status(404).json({ error: 'Node not found' });
    return null;
  }
  return { kind: 'node', id: node.id, siteId: node.site_id, address: node.address };
}

/** The client in the sites in scope: where it's monitored already, or else where it was seen last. */
async function clientSubject(req: Request, res: Response, scope: SiteScope): Promise<Subject | null> {
  const mac = normalizeMac(String(req.params.mac));
  if (!mac) { res.status(400).json({ error: 'Invalid MAC address' }); return null; }
  const inScope = siteScopeByDevice(scope, 'c.device_id');
  const row = await queryOne<{ site_id: number | null }>(
    `SELECT d.site_id FROM clients c JOIN devices d ON d.id = c.device_id
       LEFT JOIN monitor_targets t ON t.client_mac = $1 AND t.enabled AND t.site_id IS NOT DISTINCT FROM d.site_id
      WHERE c.mac_address IN ($1, UPPER($1)) AND COALESCE(c.client_type, '') <> 'vpn' ${inScope ? `AND ${inScope}` : ''}
      ORDER BY (t.id IS NOT NULL) DESC, c.active DESC, c.last_seen DESC NULLS LAST LIMIT 1`, [mac]);
  if (!row) { res.status(404).json({ error: 'Client not found' }); return null; }
  return { kind: 'client', mac, siteId: row.site_id };
}

const subjectWhere = (s: Subject): { sql: string; params: unknown[] } => (s.kind === 'node'
  ? { sql: `node_id = $1 AND check_type = 'icmp'`, params: [s.id] }
  : { sql: `client_mac = $1 AND check_type = 'icmp' AND COALESCE(site_id, 0) = COALESCE($2::int, 0)`, params: [s.mac, s.siteId] });

async function sendDetail(req: Request, res: Response, s: Subject) {
  const range = (Object.hasOwn(HISTORY_DAYS, String(req.query.range)) ? String(req.query.range) : '24h') as HistoryRange;
  const w = subjectWhere(s);
  const row = await queryOne<TargetRow>(targetsSql(w.sql), w.params);
  if (!row) return res.json({ monitor: null, limits: LIMITS });
  const [up, hist] = await Promise.all([uptimes([row.id]), history(row.id, range)]);
  return res.json({ monitor: { ...toJson(row, req), uptime: up.get(row.id) ?? null }, history: hist, limits: LIMITS });
}

class TooMany extends Error {}

async function save(req: Request, res: Response, s: Subject) {
  const w = subjectWhere(s);
  const base = await queryOne<{ interval_sec: number; fail_threshold: number }>(`SELECT interval_sec, fail_threshold FROM monitor_targets WHERE ${w.sql}`, w.params);
  const input = parseMonitorInput(req.body, base ?? undefined);
  if ('error' in input) return res.status(400).json({ error: input.error });
  if (input.enabled && s.kind === 'node' && isSiteScoped(req.user)) {
    const refusal = await monitorAddressRefusal(s.address, s.siteId);
    if (refusal) return res.status(400).json({ error: refusal });
  }
  try {
    await transaction(async (c: PoolClient) => {
      // One at a time, so two requests can't both take the last place.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('monitor_targets'))`);
      const was = (await c.query<{ id: number; enabled: boolean }>(`SELECT id, enabled FROM monitor_targets WHERE ${w.sql} FOR UPDATE`, w.params)).rows[0];
      if (input.enabled && !was?.enabled) {
        const n = (await c.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM monitor_targets WHERE enabled`)).rows[0].n;
        if (n >= MONITOR_LIMITS.maxTargets) throw new TooMany();
      }
      if (was) {
        await c.query(`UPDATE monitor_targets SET enabled = $2, interval_sec = $3, fail_threshold = $4, updated_at = NOW() WHERE id = $1`,
          [was.id, input.enabled, input.intervalSec, input.failThreshold]);
        if (!input.enabled) await endTarget(c, was.id);
      } else if (input.enabled) {
        await c.query(
          `INSERT INTO monitor_targets (check_type, node_id, client_mac, site_id, interval_sec, fail_threshold, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [input.checkType, s.kind === 'node' ? s.id : null, s.kind === 'client' ? s.mac : null, s.kind === 'client' ? s.siteId : null,
            input.intervalSec, input.failThreshold, req.user?.username ?? null]);
      }
    });
  } catch (e) {
    if (e instanceof TooMany) {
      return res.status(409).json({ error: `MikroMan monitors up to ${MONITOR_LIMITS.maxTargets} nodes and clients. Turn one off first.` });
    }
    if ((e as { code?: string }).code === '23503') return res.status(404).json({ error: 'Node not found' });
    throw e;
  }
  return sendDetail(req, res, s);
}

// GET /api/monitors/node/:id?range=24h|7d|30d — one node's state, uptime and history
router.get('/node/:id', async (req, res) => {
  const s = await nodeSubject(req, res, false);
  if (s) await sendDetail(req, res, s);
});

// PUT /api/monitors/node/:id { enabled, interval_sec?, fail_threshold?, check_type? }
router.put('/node/:id', requireWrite, async (req, res) => {
  const s = await nodeSubject(req, res, true);
  if (s) await save(req, res, s);
});

// GET /api/monitors/client/:mac?range=24h|7d|30d
router.get('/client/:mac', async (req, res) => {
  const s = await clientSubject(req, res, activeSite(req));
  if (s) await sendDetail(req, res, s);
});

// PUT /api/monitors/client/:mac { enabled, interval_sec?, fail_threshold?, check_type? }
router.put('/client/:mac', requireWrite, async (req, res) => {
  const s = await clientSubject(req, res, writableScope(req));
  if (s) await save(req, res, s);
});

export default router;
