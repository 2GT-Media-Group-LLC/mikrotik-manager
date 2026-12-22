import { Router, Request, Response } from 'express';
import { decodedPath } from '../utils/requestPath';
import * as dgram from 'dgram';
import { query, queryOne, queryWithTimeout, isQueryTimeout } from '../config/database';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { normalizeMac } from '../utils/fit';
import { logSafe } from '../utils/logSafe';
import { requireAuth, requireAdmin, requireWrite } from '../middleware/auth';
import { siteList, siteScopeByDevice, siteScopeByNullableDevice } from '../utils/siteScope';
import { unifiSightings, unifiOnlyCount } from '../services/unifi';
import { fluxDeviceFilter, roleInSite, devicesDenied } from '../utils/siteAccess';
import { activeSite, writableScope } from '../middleware/site';
import { PollerService } from '../services/PollerService';
import { getQueryApi, bucket } from '../config/influxdb';
import { fingerprintClient, DEVICE_CATEGORIES, DeviceCategory } from '../utils/clientFingerprint';
import { parseRoamLine, buildSessions, flappingSessions } from '../utils/roaming';
import { clientJourney } from '../services/roamJourney';
import { fluxString } from '@influxdata/influxdb-client';
import { counterDeltas } from '../utils/counterDeltas';
import { INFRA_PORTS_CTE, CLIENT_SIGHTINGS, CLIENT_SIGHTING_ORDER, CLIENT_MAC_COLUMNS, CLIENT_NAMES_CTE, CLIENT_NAMES_JOIN, CLIENT_NAMES_COLUMNS, withMacColumns, INFRA_MAC } from '../utils/clientPorts';
import { clientPath, deviceOwningMac, withGateway, type PathHop } from '../services/topology/clientPath';
import { activeBlock, blockClient, blockRefusal, blockTargets, listBlocks, unblockClient } from '../services/clientBlock';

// Effective category: the user's override wins; otherwise the fingerprint.
function withCategory<T extends Record<string, unknown>>(row: T): T & { device_category: string; auto_category: string } {
  const auto = fingerprintClient({
    vendor: row['vendor'] as string | null,
    hostname: row['hostname'] as string | null,
    custom_name: row['custom_name'] as string | null,
  });
  const custom = (row['custom_category'] as string | null) || null;
  return { ...row, device_category: custom ?? auto, auto_category: auto };
}

const router = Router();
router.use(requireAuth);

// A site-scoped account reaches a client only if it has been seen on one of
// its devices (P1-7). The per-client queries below are site-filtered as well.
router.use(async (req: Request, res: Response, next) => {
  const scoped = req.user?.siteRoles;
  // Decoded, as the handler's :mac is (GHSA-6xq3-q9m5-7hxp); undecodable is refused.
  const path = decodedPath(req);
  if (scoped && path === null) return res.status(400).json({ error: 'Malformed request path' });
  const m = /^\/([0-9A-Fa-f:.-]{12,17})(?:\/|$)/.exec(path ?? '');
  if (!scoped || !m) return next();
  const seen = siteScopeByDevice(Object.keys(scoped).map(Number), 'device_id');
  const rows = await query(`SELECT 1 FROM clients WHERE LOWER(mac_address) = LOWER($1) AND ${seen} LIMIT 1`, [m[1]]).catch(() => []);
  if (rows.length === 0) return res.status(404).json({ error: 'Client not found' });
  return next();
});

let pollerService: PollerService | null = null;
export function setPollerService(p: PollerService): void { pollerService = p; }

/** Log lines read for one client's roaming, and shown as they are. */
const ROAM_EVENTS_MAX = 10_000;
const ROAM_LINES_MAX = 500;

/**
 * GET /api/clients/:mac/roaming — reconstruct this client's wireless sessions.
 *
 * Built from log lines already collected into `events`, so it needs no new
 * collection and works retroactively over whatever history exists. Roaming happens
 * between polls, so the log is the only place it is visible at all (issue #105).
 */
router.get('/:mac/roaming', async (req, res) => {
  const mac = String(req.params.mac).toUpperCase();
  if (!/^[0-9A-F:]{17}$/.test(mac)) return res.status(400).json({ error: 'Invalid MAC address' });

  const range = String(req.query.range || '24h');
  const hours = range === '7d' ? 168 : range === '30d' ? 720 : range === '1h' ? 1 : 24;
  const to = new Date();
  const from = new Date(to.getTime() - hours * 3_600_000);
  const scope = siteScopeByNullableDevice(activeSite(req), 'e.device_id');

  // Time-bounded first so the scan stays small — most of an events table is login
  // noise. Both message shapes are matched: wireless lines start with the MAC,
  // DHCP lines carry it mid-string. A day more than asked for, to know where the
  // client already was when the window starts. The newest are kept when there are
  // too many: this used to keep the oldest, and a busy client's last days went missing.
  const rows = (await query<{ event_time: string; message: string; device_id: number | null; device_name: string | null }>(
    `SELECT e.event_time, e.message, e.device_id, d.name AS device_name
     FROM events e
     LEFT JOIN devices d ON d.id = e.device_id
     WHERE e.event_time > $2::timestamptz - INTERVAL '24 hours'
       AND (e.message ILIKE $1 || '@%' OR e.message ILIKE '%for ' || $1 || '%')
       ${scope ? `AND ${scope}` : ''}
     ORDER BY e.event_time DESC, e.id DESC
     LIMIT ${ROAM_EVENTS_MAX}`,
    [mac, from.toISOString()]
  )).reverse();

  const all = rows
    .map((r) => ({ message: r.message, event: parseRoamLine(r.message, new Date(r.event_time).toISOString(), r.device_name, r.device_id) }))
    .filter((r): r is { message: string; event: NonNullable<typeof r.event> } => r.event !== null && r.event.mac === mac);
  const recent = all.filter((r) => new Date(r.event.at) >= from);
  const sessions = buildSessions(recent.map((r) => r.event));
  const flapping = flappingSessions(sessions);
  const { journey, online } = await clientJourney(mac, all.map((r) => r.event), from, to, activeSite(req));

  res.json({
    mac,
    range,
    /** Where the client was and each move it made (utils/roamJourney.ts). */
    journey,
    online,
    /** Set when there were more log lines than are read: nothing older than this is shown. */
    truncatedBefore: rows.length === ROAM_EVENTS_MAX && new Date(rows[0]!.event_time) > from ? new Date(rows[0]!.event_time).toISOString() : null,
    // The lines it was read from, newest first, for whoever wants to check.
    lines: req.query.lines === '1'
      ? recent.slice(-ROAM_LINES_MAX).reverse().map((r) => ({ at: r.event.at, device: r.event.deviceName, message: r.message }))
      : undefined,
    // Left out for the page, which draws the journey: a busy client's are megabytes.
    sessions: req.query.sessions === '0' ? undefined : [...sessions].reverse(), // newest first
    totalRoams: sessions.reduce((n, s) => n + s.hops.length, 0),
    flappingSessions: flapping.length,
    /** Radios this client has been seen on, most-used first. */
    radios: Object.entries(
      sessions.flatMap((s) => s.path).reduce<Record<string, number>>((acc, i) => {
        acc[i] = (acc[i] ?? 0) + 1;
        return acc;
      }, {})
    ).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
  });
});

// GET /api/clients
/** Under the browser's 30-second request timeout, so the page hears why. */
const CLIENT_LIST_TIMEOUT_MS = 25_000;

router.get('/', async (req, res) => {
  const {
    deviceId, active, search, client_type, limit = '100', offset = '0', sort, dir,
    vlan_id, signal_min, signal_max, infra,
  } = req.query;

  // Whitelist sortable columns → safe SQL expressions on the outer (deduped)
  // result. Sorting must run server-side across the whole dataset, not just the
  // current page, or column sorts appear to do nothing when a page is uniform.
  const SORT_EXPR: Record<string, string> = {
    hostname: `LOWER(COALESCE(NULLIF(deduped.custom_name, ''), NULLIF(deduped.hostname, ''), deduped.mac_hostname, ''))`,
    vendor: `LOWER(COALESCE(deduped.vendor, ''))`,
    // Regex-guard the inet cast so non-IP/empty values can't error; sorts numerically.
    ip_address: `CASE WHEN deduped.ip_address ~ '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$' THEN deduped.ip_address::inet END`,
    client_type: `deduped.client_type`,
    interface_name: `LOWER(COALESCE(deduped.interface_name, ''))`,
    vlan_id: `deduped.vlan_id`,
    device_name: `LOWER(COALESCE(deduped.device_name, ''))`,
    traffic_today_bytes: `traffic_today_bytes`,
    last_seen: `deduped.mac_last_seen`,
    // Asked for by Stanley (discussion #85). Wired clients have no SSID or
    // signal; NULLIF keeps a blank SSID NULL so NULLS LAST puts them at the end
    // in both directions. Signal is dBm, so descending is strongest first.
    ssid: `LOWER(NULLIF(deduped.ssid, ''))`,
    signal_strength: `deduped.signal_strength`,
    // #252: link rate, from the access point's side (tx = towards the client).
    tx_rate_bps: `deduped.tx_rate_bps`,
  };
  const sortExpr = SORT_EXPR[String(sort)] ?? SORT_EXPR.last_seen;
  const sortDir = String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  // Stable, predictable: chosen column, then mac as a deterministic tiebreaker.
  const orderBy = `ORDER BY ${sortExpr} ${sortDir} NULLS LAST, deduped.mac_address ASC`;

  // Filters split across the deduplication boundary, and the split is the whole
  // point of this block.
  //
  // A MAC can carry several rows — one per device that has seen it — and the
  // DISTINCT ON below reduces them to the single row the table displays. Which
  // side a filter belongs on therefore depends on what it means:
  //
  //   * Filters that choose which *sightings* to consider (device, site,
  //     search) run before, so they shape what deduplication has to pick from.
  //   * Filters on values the table *shows* (online, type, VLAN, signal) run
  //     after, or the filter and the column disagree. Online is whether any
  //     sighting is live (#363): the row shown is the one that says where the
  //     client is, which overnight can be a switch that has gone quiet on it.
  //
  // Both halves matter here. A wireless client's MAC is also learned by the
  // switch its AP uplinks to, so it holds both a wireless and a wired row — on
  // this fleet all 13 wireless clients do — and deduplication resolves that in
  // favour of wireless. Filtering the raw rows returned every one of them under
  // "wired" while the list showed them as wireless. Equally, a client seen by two
  // APs at different strengths would appear in a signal band its displayed row is
  // not in (#100).
  const filters: string[] = [];
  const outerFilters: string[] = [];
  const filterParams: unknown[] = [];
  let idx = 1;

  // ── Before deduplication: which sightings count ──
  if (deviceId) {
    filters.push(`c.device_id = $${idx++}`);
    filterParams.push(deviceId);
  }
  // Site scoping belongs on the sighting side: a MAC seen by a device in
  // another site is that site's client, not this one's. Expressed as a
  // subquery on device_id rather than d.site_id because the count query below
  // does not join devices (issue #130).
  const siteFilter = siteScopeByDevice(activeSite(req), 'c.device_id');
  if (siteFilter) filters.push(siteFilter);
  if (search) {
    filters.push(`(c.mac_address ILIKE $${idx} OR c.custom_name ILIKE $${idx} OR c.hostname ILIKE $${idx} OR c.ip_address ILIKE $${idx} OR c.vendor ILIKE $${idx})`);
    filterParams.push(`%${search}%`);
    idx++;
  }

  // Managed devices' own MACs and VRRP's virtual MACs aren't clients (#363):
  // left out unless asked for, and counted so the page can say so.
  const scopeFilters = [...filters];
  const scopeParams = [...filterParams];
  if (infra !== 'show') filters.push(`NOT ${INFRA_MAC}`);

  // The sighting filters alone, for the VLAN choices below.
  const preParams = [...filterParams];

  // ── After deduplication: must match the row on screen ──
  const onlineFilter = active === 'true' ? `deduped.mac_active` : null;
  if (onlineFilter) outerFilters.push(onlineFilter);
  if (client_type) {
    outerFilters.push(`deduped.client_type = $${idx++}`);
    filterParams.push(client_type);
  }
  if (vlan_id) {
    outerFilters.push(`deduped.vlan_id = $${idx++}`);
    filterParams.push(vlan_id);
  }
  // Signal range, so the AP-density chart can hand off the band the user clicked
  // (issues #99, #100). Bounds are inclusive of min and exclusive of max, matching
  // how the density buckets are drawn.
  if (signal_min) {
    outerFilters.push(`deduped.signal_strength >= $${idx++}`);
    filterParams.push(Number(signal_min));
  }
  if (signal_max) {
    outerFilters.push(`deduped.signal_strength < $${idx++}`);
    filterParams.push(Number(signal_max));
  }
  // Category is deliberately absent. The effective category is the user's override
  // where set, otherwise a fingerprint computed in JS from vendor and hostname
  // (utils/clientFingerprint) — there is no column to filter on, and filtering after
  // pagination would produce wrong counts. Persisting the fingerprint would fix it,
  // at the cost of going stale whenever the rules change.

  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  // Integers from the site scope, safe to inline.
  const trafficSites = siteList(activeSite(req))?.filter((n) => Number.isSafeInteger(n)) ?? null;
  const outerWhere = outerFilters.length ? `WHERE ${outerFilters.join(' AND ')}` : '';

  // Deduplicate by MAC address across devices: the sighting that says where
  // each client is (CLIENT_SIGHTING_ORDER), with online and last seen from all
  // of its sightings (CLIENT_MAC_COLUMNS).
  // The inner DISTINCT ON picks the best row per MAC; the outer query applies final sort + pagination.
  const sql = `
    WITH ${INFRA_PORTS_CTE}, ${CLIENT_NAMES_CTE}
    SELECT deduped.*,
           -- Today's traffic is kept per site (J4): add up the sites in view.
           -- A lookup per client on the table's key, not a join to a grouped
           -- subquery: the planner read that join as a loop over every
           -- client's traffic for each client, which took a site with 6,000
           -- online clients past the 30-second timeout (#697).
           -- float8 so node-pg returns a number (bigint would arrive as a string)
           COALESCE((SELECT SUM(t.upload_bytes + t.download_bytes)
                       FROM client_traffic_daily t
                      WHERE t.mac_address = LOWER(deduped.mac_address) AND t.day = CURRENT_DATE
                        ${trafficSites ? `AND t.site_id = ANY(ARRAY[${trafficSites.join(',')}]::int[])` : ''}), 0)::float8 AS traffic_today_bytes
    FROM (
      SELECT DISTINCT ON (c.mac_address)
        c.*, d.name as device_name,
        COALESCE(c.capsman_ssid, wi.ssid) as ssid,
        ${CLIENT_MAC_COLUMNS}, ${CLIENT_NAMES_COLUMNS}
      FROM ${CLIENT_SIGHTINGS} c
      JOIN devices d ON d.id = c.device_id
      LEFT JOIN wireless_interfaces wi
        ON wi.device_id = c.device_id AND wi.name = c.interface_name
      LEFT JOIN client_names cn ON ${CLIENT_NAMES_JOIN('c', 'd')}
      ${where}
      WINDOW mac AS (PARTITION BY c.mac_address)
      ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}
    ) deduped
    ${outerWhere}
    ${orderBy}
    LIMIT $${idx++} OFFSET $${idx}
  `;
  // limit=0 asks for the total alone (the Dashboard's wireless client count).
  // The page of rows and the VLAN choices are two more deduplications of every
  // sighting, for nothing.
  const countOnly = parseInt(String(limit), 10) === 0;
  // The four reads run side by side, each stopped by Postgres after
  // CLIENT_LIST_TIMEOUT_MS: a query the browser has given up on mustn't run
  // on, or a page that refreshes stacks them up until every core is busy
  // (#697).
  const q = <T,>(text: string, params: unknown[]) => queryWithTimeout<T>(text, params, CLIENT_LIST_TIMEOUT_MS);
  let clients: Record<string, unknown>[];
  let countResult: { total: string }[];
  let vlanRows: { vlan_id: number }[];
  let infraRows: { n: number }[];
  try {
    [clients, countResult, vlanRows, infraRows] = await Promise.all([
      countOnly ? Promise.resolve([]) : q<Record<string, unknown>>(sql, [...filterParams, parseInt(String(limit), 10), parseInt(String(offset), 10)]),
      q<{ total: string }>(
        `WITH ${INFRA_PORTS_CTE}
         SELECT COUNT(*) as total FROM (
           SELECT DISTINCT ON (c.mac_address) c.client_type, c.vlan_id, c.signal_strength, ${CLIENT_MAC_COLUMNS}
           FROM ${CLIENT_SIGHTINGS} c
           ${where}
           WINDOW mac AS (PARTITION BY c.mac_address)
           ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}
         ) deduped
         ${outerWhere}`,
        filterParams,
      ),
      // Every VLAN among the clients in view, not just this page's, so the filter
      // offers all of them (outside review U14). The VLAN filter itself isn't
      // applied, or choosing one would hide the others.
      countOnly ? Promise.resolve([]) : q<{ vlan_id: number }>(
        `WITH ${INFRA_PORTS_CTE}
         SELECT DISTINCT deduped.vlan_id FROM (
           SELECT DISTINCT ON (c.mac_address) c.vlan_id, ${CLIENT_MAC_COLUMNS}
           FROM ${CLIENT_SIGHTINGS} c
           ${where}
           WINDOW mac AS (PARTITION BY c.mac_address)
           ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}
         ) deduped
         WHERE deduped.vlan_id IS NOT NULL${onlineFilter ? ` AND ${onlineFilter}` : ''}
         ORDER BY 1`,
        preParams,
      ).catch((e) => { if (isQueryTimeout(e)) throw e; return []; }),
      // How many network-device MACs the list leaves out, among the sightings in view.
      q<{ n: number }>(
        `SELECT COUNT(DISTINCT c.mac_address)::int AS n FROM clients c
          WHERE ${[...scopeFilters, INFRA_MAC].join(' AND ')}`,
        scopeParams,
      ).catch((e) => { if (isQueryTimeout(e)) throw e; return []; }),
    ]);
  } catch (err) {
    if (!isQueryTimeout(err)) throw err;
    return res.status(503).json({
      error: `Listing clients took longer than ${CLIENT_LIST_TIMEOUT_MS / 1000} seconds and was stopped. Search or filter by device to list fewer.`,
      code: 'query_timeout',
    });
  }

  // Where a UniFi console sees each client (1.2): the access point or switch
  // it's really on, where a MikroTik only hears it through an uplink.
  const viewSites = siteList(activeSite(req));
  const rowsOut = clients.map((r) => withCategory(withMacColumns(r)));
  const [unifi, unifiOnly] = countOnly ? [new Map(), 0] : await Promise.all([
    unifiSightings(rowsOut.map((r) => String(r.mac_address ?? '')), viewSites).catch(() => new Map()),
    unifiOnlyCount(viewSites).catch(() => 0),
  ]);
  res.json({
    clients: rowsOut.map((r) => {
      const u = unifi.get(String(r.mac_address ?? '').toLowerCase());
      return u ? { ...r, unifi: u } : r;
    }),
    total: parseInt(countResult[0]?.total || '0', 10),
    vlans: vlanRows.map((v) => v.vlan_id),
    network_device_macs: infraRows[0]?.n ?? 0,
    unifi_only: unifiOnly,
  });
});

// ─── Blocking a client ────────────────────────────────────────────────────────

// GET /api/clients/blocked — clients blocked now, in the sites the account can see.
router.get('/blocked', async (req, res) => {
  const roles = req.user?.siteRoles;
  const site = activeSite(req);
  const ids = roles ? Object.keys(roles).map(Number).filter((id) => typeof site !== 'number' || id === site)
    : typeof site === 'number' ? [site] : Array.isArray(site) ? site : null;
  res.json(await listBlocks(ids));
});

// GET /api/clients/:mac/block — the active block, and where a block would go.
router.get('/:mac/block', async (req, res) => {
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.status(400).json({ error: 'Invalid MAC address' });
  const [block, plan, refusal] = await Promise.all([activeBlock(mac), blockTargets(mac), blockRefusal(mac)]);
  res.json({ block, targets: plan.targets, notes: plan.notes, refusal });
});

/** A block's end from the request: `until` (ISO) or `minutes`; neither means until unblocked. */
function blockUntil(body: Record<string, unknown> | undefined): Date | null | 'bad' {
  if (body?.minutes != null) {
    const m = Number(body.minutes);
    if (!Number.isInteger(m) || m < 1 || m > 525_600) return 'bad';
    return new Date(Date.now() + m * 60_000);
  }
  if (body?.until != null && body.until !== '') {
    const t = new Date(String(body.until));
    if (Number.isNaN(t.getTime()) || t.getTime() <= Date.now()) return 'bad';
    return t;
  }
  return null;
}

// POST /api/clients/:mac/block — block it on its router and the site's Wi-Fi.
router.post('/:mac/block', requireWrite, async (req, res) => {
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.status(400).json({ error: 'Invalid MAC address' });
  const until = blockUntil(req.body);
  if (until === 'bad') return res.status(400).json({ error: 'The block must end in the future, and within a year.' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) || null : null;
  const refusal = await blockRefusal(mac);
  if (refusal) return res.status(409).json({ error: refusal });
  const plan = await blockTargets(mac);
  if (plan.targets.length === 0) return res.status(404).json({ error: 'There is nowhere to block this client: no router or access point in its site is managed.' });
  const denied = await devicesDenied(req.user!, plan.targets.map((t) => t.device_id), 'operator');
  if (denied.length) return res.status(403).json({ error: 'Blocking this client needs the operator role on its site.' });
  const out = await blockClient(mac, { until, reason, username: req.user?.username ?? null, userId: req.user?.userId ?? null });
  const ok = out.results.some((r) => r.ok);
  return res.status(ok ? 200 : 502).json({ ...out, ...(ok ? {} : { error: out.results.map((r) => `${r.name}: ${r.error}`).join('; ') }) });
});

// DELETE /api/clients/:mac/block — lift it everywhere it was written.
router.delete('/:mac/block', requireWrite, async (req, res) => {
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.status(400).json({ error: 'Invalid MAC address' });
  const block = await activeBlock(mac);
  const plan = await blockTargets(mac);
  const ids = [...new Set([...(block?.devices ?? []).map((d) => d.device_id), ...plan.targets.map((t) => t.device_id)])];
  if (ids.length === 0) return res.status(404).json({ error: 'This client isn’t blocked.' });
  const denied = await devicesDenied(req.user!, ids, 'operator');
  if (denied.length) return res.status(403).json({ error: 'Unblocking this client needs the operator role on its site.' });
  const out = await unblockClient(mac, req.user?.username ?? null);
  const failed = out.results.filter((r) => !r.ok);
  return res.status(failed.length ? 502 : 200).json({ ...out, ...(failed.length ? { error: failed.map((r) => `${r.name}: ${r.error}`).join('; ') } : {}) });
});

// GET /api/clients/:mac — detail view with SSID, VLAN name, device type, and its path to the top of the site
router.get('/:mac', async (req, res) => {
  const mac = req.params.mac.toLowerCase();

  // The sighting that says where the client is (CLIENT_SIGHTING_ORDER, #363);
  // online and last seen come from all its sightings. Its way up is worked out
  // after (clientPath).
  const rows = await query<Record<string, unknown>>(
    `WITH ${INFRA_PORTS_CTE}, ${CLIENT_NAMES_CTE}
     SELECT c.*, d.name as device_name, d.device_type,
            ${CLIENT_MAC_COLUMNS}, ${CLIENT_NAMES_COLUMNS},
            COALESCE(c.capsman_ssid, wi.ssid) as ssid,
            v.name as vlan_name
     FROM ${CLIENT_SIGHTINGS} c
     JOIN devices d ON d.id = c.device_id
     LEFT JOIN wireless_interfaces wi
       ON wi.device_id = c.device_id AND wi.name = c.interface_name
     LEFT JOIN client_names cn ON ${CLIENT_NAMES_JOIN('c', 'd')}
     -- The VLAN's name where the client is, or else on the device that
     -- reported it (a CAPsMAN controller, #365).
     LEFT JOIN LATERAL (
       SELECT vv.name FROM vlans vv
        WHERE vv.device_id IN (c.device_id, c.reported_by_device_id) AND vv.vlan_id = c.vlan_id
        ORDER BY (vv.device_id = c.device_id) DESC
        LIMIT 1
     ) v ON TRUE
     WHERE LOWER(c.mac_address) = $1
       ${siteScopeByDevice(activeSite(req), 'c.device_id') ? `AND ${siteScopeByDevice(activeSite(req), 'c.device_id')}` : ''}
     WINDOW mac AS (PARTITION BY c.mac_address)
     ORDER BY ${CLIENT_SIGHTING_ORDER}
     LIMIT 1`,
    [mac]
  );

  // A managed device's own address, heard by every switch around it: the
  // page is about that device, and its path starts there rather than at a
  // neighbour that heard it (which led back to the device itself).
  if (!rows.length) return res.status(404).json({ error: 'Client not found' });
  const own = await deviceOwningMac(mac, siteScopeByDevice(activeSite(req), 'd.id'));
  const row = withCategory(withMacColumns(rows[0]));
  const start = own ? Number(own.id) : Number(row.device_id);
  // The way to the top of the site, a step at a time (see clientPath).
  // A step into a site the viewer can't see is named but not identified.
  const user = req.user;
  const canSee = (siteId: number | null) => !!user && roleInSite(user, siteId) != null;
  // Then the site's SNMP gateway and the internet, where discovery shows the way.
  const path = await clientPath(start, canSee)
    .then((hops) => withGateway(start, hops).catch(() => hops))
    .catch((e) => {
      console.warn('[Clients] path for %s: %s', logSafe(mac), logSafe((e as Error).message));
      return [] as PathHop[];
    });
  const first = path[0];
  const unifi = (await unifiSightings([mac], siteList(activeSite(req))).catch(() => new Map())).get(mac) ?? null;
  return res.json({
    ...row,
    unifi,
    path,
    own_device: own ? { id: Number(own.id), name: own.name, device_type: own.device_type, ip_address: own.ip_address } : null,
    // The first step, as the page read it before the whole path (kept for API users).
    upstream_device_id: own ? null : first?.device_id ?? null,
    upstream_interface: own ? null : first?.port ?? null,
    upstream_device_name: own ? null : first?.name ?? null,
    upstream_device_type: own ? null : first?.device_type ?? null,
    upstream_device_ip: own ? null : first?.ip ?? null,
    upstream_managed: own || !first ? null : first.managed,
  });
});

// GET /api/clients/:mac/presence?range=2h|24h|7d — connectivity timeline from InfluxDB
router.get('/:mac/presence', async (req, res) => {
  const mac = req.params.mac.toLowerCase();
  const rangeRaw = String(req.query.range || '24h');
  const allowedRanges: Record<string, string> = { '2h': '2h', '24h': '24h', '7d': '7d' };
  const range = allowedRanges[rangeRaw] || '24h';

  // Window size: 5m for 2h/24h, 30m for 7d
  const window = range === '7d' ? '30m' : '5m';

  const queryApi = getQueryApi();
  const deviceFlux = await fluxDeviceFilter(activeSite(req));
  // Group by mac_address only (drop device_id) so that all devices reporting the
  // same client are merged into one series. fn:max means online=1 if any device
  // saw the client in that window; createEmpty+fill gives offline=0 for gaps.
  const fluxQuery = `
    from(bucket: "${bucket}")
      |> range(start: -${range})
      |> filter(fn: (r) => r._measurement == "client_presence")
      |> filter(fn: (r) => r._field == "online")
      |> filter(fn: (r) => r.mac_address == ${fluxString(String(mac))})
      ${deviceFlux}
      |> group(columns: ["_measurement", "_field", "mac_address"])
      |> aggregateWindow(every: ${window}, fn: max, createEmpty: true)
      |> fill(value: 0)
      |> yield(name: "presence")
  `;

  const points: { time: string; online: number }[] = [];
  try {
    await queryApi.collectRows(fluxQuery, (row, tableMeta) => {
      const time = tableMeta.get(row, '_time') as string;
      const value = tableMeta.get(row, '_value') as number;
      points.push({ time, online: value != null ? Math.round(value) : 0 });
    });
  } catch {
    // InfluxDB not available or no data yet
  }

  return res.json(points);
});

// GET /api/clients/:mac/traffic?range=2h|24h|7d — wireless tx/rx rate graph
router.get('/:mac/traffic', async (req, res) => {
  const mac = req.params.mac.toLowerCase();
  const rangeRaw = String(req.query.range || '24h');
  const allowedRanges: Record<string, string> = { '2h': '2h', '24h': '24h', '7d': '7d' };
  const range = allowedRanges[rangeRaw] || '24h';

  const window = range === '7d' ? '30m' : '5m';

  const queryApi = getQueryApi();
  const deviceFlux = await fluxDeviceFilter(activeSite(req));
  // Simple query: get the last cumulative byte counter value per time window.
  // Non-negative differences are computed in TypeScript below — avoids the
  // fragile non_negative_difference+pivot combination in Flux.
  const fluxQuery = `
    from(bucket: "${bucket}")
      |> range(start: -${range})
      |> filter(fn: (r) => r._measurement == "client_presence")
      |> filter(fn: (r) => r._field == "tx_bytes" or r._field == "rx_bytes")
      |> filter(fn: (r) => r.mac_address == ${fluxString(String(mac))})
      ${deviceFlux}
      |> group(columns: ["_measurement", "_field", "mac_address", "device_id"])
      |> aggregateWindow(every: ${window}, fn: last, createEmpty: false)
      |> yield(name: "traffic_raw")
  `;

  // Each device keeps its own byte counter for a client, so deltas are taken
  // per device and only then added up. Taking them across a merged series
  // subtracted one access point's counter from another's (J4).
  const raw: { time: string; field: string; device: string; value: number }[] = [];
  try {
    await queryApi.collectRows(fluxQuery, (row, tableMeta) => {
      const time   = tableMeta.get(row, '_time')  as string;
      const field  = tableMeta.get(row, '_field') as string;
      const device = String(tableMeta.get(row, 'device_id') ?? '');
      const value  = tableMeta.get(row, '_value') as number;
      if (time && field && value != null) raw.push({ time, field, device, value });
    });
  } catch (err) {
    // Literal format string, value as an argument: with a template here, a mac
    // containing "%s" would turn the message into a format string and consume
    // `err` as its substitution (CodeQL js/tainted-format-string).
    console.error('[clients/traffic] Flux error for %s:', logSafe(mac), err);
  }

  const txDeltas = counterDeltas(raw.filter(p => p.field === 'tx_bytes'));
  const rxDeltas = counterDeltas(raw.filter(p => p.field === 'rx_bytes'));

  const times = [...new Set([...txDeltas.keys(), ...rxDeltas.keys()])].sort();
  const windowSec = range === '7d' ? 1800 : 300;
  const points = times.map((time, i) => ({
    time,
    tx_bytes: txDeltas.get(time) ?? 0,
    rx_bytes: rxDeltas.get(time) ?? 0,
    // What the delta covers, for showing it as a rate: back to the point before
    // (a gap with no sightings counts in full, as the counter kept running), or
    // one window for the first. The newest is the window still filling up.
    seconds: i === 0 ? windowSec : Math.max(1, (Date.parse(time) - Date.parse(times[i - 1])) / 1000),
  }));

  return res.json(points);
});

// GET /api/clients/:mac/signal?range=2h|24h|7d — signal strength over time
router.get('/:mac/signal', async (req, res) => {
  const mac = req.params.mac.toLowerCase();
  const rangeRaw = String(req.query.range || '24h');
  const allowedRanges: Record<string, string> = { '2h': '2h', '24h': '24h', '7d': '7d' };
  const range = allowedRanges[rangeRaw] || '24h';

  const window = range === '7d' ? '30m' : '5m';

  const queryApi = getQueryApi();
  const deviceFlux = await fluxDeviceFilter(activeSite(req));
  const fluxQuery = `
    from(bucket: "${bucket}")
      |> range(start: -${range})
      |> filter(fn: (r) => r._measurement == "client_presence")
      |> filter(fn: (r) => r._field == "signal_strength")
      |> filter(fn: (r) => r.mac_address == ${fluxString(String(mac))})
      ${deviceFlux}
      |> group(columns: ["_measurement", "_field", "mac_address"])
      |> aggregateWindow(every: ${window}, fn: mean, createEmpty: false)
      |> yield(name: "signal")
  `;

  const points: { time: string; signal_strength: number }[] = [];
  try {
    await queryApi.collectRows(fluxQuery, (row, tableMeta) => {
      const time  = tableMeta.get(row, '_time')  as string;
      const value = tableMeta.get(row, '_value') as number;
      if (time && value != null) points.push({ time, signal_strength: Math.round(value) });
    });
  } catch (err) {
    // Literal format string, value as an argument: with a template here, a mac
    // containing "%s" would turn the message into a format string and consume
    // `err` as its substitution (CodeQL js/tainted-format-string).
    console.error('[clients/signal] Flux error for %s:', logSafe(mac), err);
  }

  return res.json(points);
});

// POST /api/clients/:mac/wol — send Wake-on-LAN magic packet
router.post('/:mac/wol', requireWrite, async (req, res) => {
  const mac = req.params.mac.replace(/[^0-9a-fA-F:.-]/g, '');
  const hexMac = mac.replace(/[:\-.]/g, '');
  if (hexMac.length !== 12) {
    return res.status(400).json({ error: 'Invalid MAC address' });
  }

  // Only for a client the account can see (P1-7).
  const scope = siteScopeByDevice(activeSite(req), 'device_id');
  if (scope) {
    const seen = await query(`SELECT 1 FROM clients WHERE REPLACE(REPLACE(LOWER(mac_address), ':', ''), '-', '') = $1 AND ${scope} LIMIT 1`, [hexMac.toLowerCase()]);
    if (seen.length === 0) return res.status(404).json({ error: 'Client not found' });
  }

  // Build magic packet: 6 bytes of 0xFF + MAC repeated 16 times
  const macBytes = Buffer.from(hexMac, 'hex');
  const magic = Buffer.alloc(102);
  magic.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(magic, 6 + i * 6);
  }

  return new Promise<void>((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', (err) => {
      socket.close();
      res.status(500).json({ error: `WoL send failed: ${err.message}` });
      resolve();
    });
    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(magic, 0, magic.length, 9, '255.255.255.255', (err) => {
        socket.close();
        if (err) {
          res.status(500).json({ error: `WoL send failed: ${err.message}` });
        } else {
          res.json({ success: true, message: `Magic packet sent to ${mac}` });
        }
        resolve();
      });
    });
  });
});

/**
 * POST /api/clients/:mac/disconnect { confirm_managed? } — kick a wireless
 * client off its access point (#338), as WinBox's Remove on the registration
 * table does; it reassociates by itself, normally within seconds. No config
 * changes, so it doesn't go through Change Guard.
 *
 * A "client" can be a managed MikroTik in station mode (a wireless backhaul):
 * dropping it drops everything behind it, the manager's path included, so that
 * case needs confirm_managed and is otherwise answered 409 with the device.
 */
router.post('/:mac/disconnect', requireWrite, async (req, res) => {
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.status(400).json({ error: 'Invalid MAC address' });

  // Only where the account may make changes, and only where it's connected now.
  const scope = siteScopeByDevice(writableScope(req), 'c.device_id');
  const where = await query<{ device_id: number; name: string }>(
    `SELECT DISTINCT c.device_id, d.name
       FROM clients c JOIN devices d ON d.id = c.device_id
      WHERE LOWER(c.mac_address) = $1 AND c.client_type = 'wireless' AND c.active
        ${scope ? `AND ${scope}` : ''}`,
    [mac]
  );
  if (where.length === 0) {
    return res.status(404).json({ error: 'This client isn’t connected to a wireless device you can manage right now.' });
  }

  if (req.body?.confirm_managed !== true) {
    const managed = await queryOne<{ name: string }>(
      `SELECT d.name FROM interfaces i JOIN devices d ON d.id = i.device_id WHERE LOWER(i.mac_address) = $1 LIMIT 1`,
      [mac]
    );
    if (managed) {
      return res.status(409).json({
        managed_device: managed.name,
        error: `This is ${managed.name}, a managed device. Disconnecting it drops it and anything reached through it until it reconnects, possibly including the manager's connection to them.`,
      });
    }
  }

  let removed = 0;
  const from: string[] = [];
  const failed: string[] = [];
  for (const w of where) {
    const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [w.device_id]);
    if (!device) continue;
    const c = new DeviceCollector(device);
    try {
      await c.connect();
      const n = await c.disconnectWirelessClient(mac);
      if (n > 0) { removed += n; from.push(w.name); }
    } catch (err) {
      failed.push(`${w.name}: ${(err as Error).message}`);
    } finally {
      try { c.disconnect(); } catch { /* ignore */ }
    }
  }
  console.log(`[clients] disconnect ${logSafe(mac)} by ${logSafe(req.user?.username ?? '?')}: removed ${removed} from ${logSafe(from.join(',') || '-')}${failed.length ? `; failed ${logSafe(failed.join('; '))}` : ''}`);

  if (removed === 0) {
    return failed.length
      ? res.status(502).json({ error: `Couldn't reach the access point: ${failed.join('; ')}` })
      : res.status(404).json({ error: 'The client wasn’t in the access point’s registration table; it may have just left.' });
  }
  return res.json({ message: `Disconnected from ${from.join(', ')}. It normally reconnects within a few seconds.`, removed, failed });
});

/**
 * Restricts a client edit to the records in the sites the account can write
 * to (P1-7, J4). A MAC can be on record at several sites; an edit made in one
 * must not rename or annotate another customer's record of it. '' when
 * unscoped. Site ids are integers, safe to inline.
 */
function inScope(req: Request): string {
  const pred = siteScopeByDevice(writableScope(req), 'device_id');
  return pred ? `AND ${pred}` : '';
}

// PUT /api/clients/:mac/hostname  (writes to custom_name — user-set names persist across collector cycles)
router.put('/:mac/hostname', requireWrite, async (req, res) => {
  const { hostname } = req.body as { hostname?: string };
  const mac = req.params.mac.toLowerCase();

  const result = await query(
    `UPDATE clients SET custom_name = $1 WHERE LOWER(mac_address) = $2 ${inScope(req)} RETURNING *`,
    [hostname || null, mac]
  );
  if (!result.length) return res.status(404).json({ error: 'Client not found' });
  return res.json(result[0]);
});

// PUT /api/clients/:mac/category — override (or clear) the fingerprinted device category
router.put('/:mac/category', requireWrite, async (req, res) => {
  const { category } = req.body as { category?: string | null };
  const mac = req.params.mac.toLowerCase();

  const clear = category === null || category === undefined || category === '';
  if (!clear && !DEVICE_CATEGORIES.includes(category as DeviceCategory)) {
    return res.status(400).json({ error: `category must be one of: ${DEVICE_CATEGORIES.join(', ')} (or null to revert to automatic)` });
  }

  const result = await query(
    `UPDATE clients SET custom_category = $1 WHERE LOWER(mac_address) = $2 ${inScope(req)} RETURNING *`,
    [clear ? null : category, mac]
  );
  if (!result.length) return res.status(404).json({ error: 'Client not found' });
  return res.json(withCategory(result[0] as Record<string, unknown>));
});

// PUT /api/clients/:mac/notes — update the comment/notes field
router.put('/:mac/notes', requireWrite, async (req, res) => {
  const { notes } = req.body as { notes?: string };
  const mac = req.params.mac.toLowerCase();

  const result = await query(
    `UPDATE clients SET comment = $1 WHERE LOWER(mac_address) = $2 ${inScope(req)} RETURNING *`,
    [notes ?? null, mac]
  );
  if (!result.length) return res.status(404).json({ error: 'Client not found' });
  return res.json(result[0]);
});

// POST /api/clients/purge — immediately delete inactive clients older than retention period
router.post('/purge', requireAdmin, async (_req, res) => {
  if (!pollerService) return res.status(503).json({ error: 'Poller not available' });
  const count = await pollerService.pruneStaleClientsNow();
  return res.json({ message: `Purged ${count} stale client record(s)`, count });
});

export default router;
