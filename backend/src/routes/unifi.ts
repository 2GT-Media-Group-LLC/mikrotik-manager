/**
 * UniFi consoles (1.2): a console added once brings its adopted devices,
 * which show by role next to the MikroTik and SNMP devices, and its clients.
 * Read with an API key made on the console; a site's admin adds and changes
 * consoles, and the key goes in and never comes back out. Restarting a device
 * and power-cycling a PoE port take write access to the site; both can be
 * reviewed first ("Review changes").
 */
import { Router, Request } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { encrypt } from '../utils/crypto';
import { logSafe } from '../utils/logSafe';
import { previewContext } from '../utils/previewContext';
import { consoleUrl, apiKeyOk, unifiId } from '../utils/unifi';
import {
  readConsoleInfo, runConsole, sendAction, actionRequest, configOf,
  type ConsoleRow, type DeviceRow, type UnifiConfig,
} from '../services/unifi';

const router = Router();
router.use(requireAuth);

function isAdminOf(req: Request, siteId: number): boolean {
  const u = req.user;
  if (!u) return false;
  if (!u.siteRoles) return u.role === 'admin';
  return u.siteRoles[siteId] === 'admin';
}

/** Admin or operator in the site. */
function canWriteIn(req: Request, siteId: number): boolean {
  const u = req.user;
  if (!u) return false;
  const role = u.siteRoles ? u.siteRoles[siteId] : u.role;
  return role === 'admin' || role === 'operator';
}

function visibleSites(req: Request): number[] | null {
  const roles = req.user?.siteRoles;
  const site = activeSite(req);
  if (roles) return Object.keys(roles).map(Number).filter((id) => typeof site !== 'number' || id === site);
  return typeof site === 'number' ? [site] : Array.isArray(site) ? site : null;
}

/** "AND <col> = ANY(...)" for the sites in view, or nothing for all of them. */
function siteFilter(req: Request, col: string, params: unknown[]): string {
  const sites = visibleSites(req);
  if (sites === null) return '';
  params.push(sites);
  return ` AND ${col} = ANY($${params.length}::int[])`;
}

/** What the browser sees of a console: never the key. */
function consoleView(r: ConsoleRow & { site_name?: string | null; devices?: number; online?: number; clients?: number }) {
  return {
    id: r.id, site_id: r.site_id, site_name: r.site_name ?? null, name: r.name, url: r.url,
    unifi_site_id: r.unifi_site_id, unifi_site_name: r.unifi_site_name, tls_verify: r.tls_verify, enabled: r.enabled,
    app_version: r.app_version, last_read_at: r.last_read_at, last_error: r.last_error, config_read_at: r.config_read_at,
    devices: Number(r.devices ?? 0), online: Number(r.online ?? 0), clients: Number(r.clients ?? 0),
  };
}

const COUNTS = `
  (SELECT COUNT(*) FROM unifi_devices d WHERE d.console_id = c.id)::int AS devices,
  (SELECT COUNT(*) FROM unifi_devices d WHERE d.console_id = c.id AND d.online)::int AS online,
  (SELECT COUNT(*) FROM unifi_clients u WHERE u.console_id = c.id)::int AS clients`;

async function consoleFor(req: Request, id: unknown): Promise<(ConsoleRow & { site_name: string | null }) | null> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const params: unknown[] = [n];
  return queryOne<ConsoleRow & { site_name: string | null }>(
    `SELECT c.*, s.name AS site_name FROM unifi_consoles c LEFT JOIN sites s ON s.id = c.site_id
      WHERE c.id = $1${siteFilter(req, 'c.site_id', params)}`, params);
}

type Form = { site_id: number; name: string | null; url: string; key: string; tls_verify: boolean; enabled: boolean; unifi_site_id: string | null };

/**
 * The form, checked. A key left out keeps the stored one, but only for the
 * address it was saved for, with the certificate still checked if it was: a
 * saved key is never sent somewhere it wasn't saved for, as with the
 * firewall API form (clientIpSources.ts parseApi).
 */
function parseForm(body: Record<string, unknown>, stored?: ConsoleRow): Form | { error: string } {
  const site_id = Number(body.site_id ?? stored?.site_id);
  if (!Number.isSafeInteger(site_id) || site_id <= 0) return { error: 'Pick a site.' };
  const url = consoleUrl(body.url ?? stored?.url);
  if (!url) return { error: 'Enter the console\'s address, like 192.168.1.1 or https://unifi.example.lan.' };
  const tls_verify = typeof body.tls_verify === 'boolean' ? body.tls_verify : (stored?.tls_verify ?? false);
  let key: string;
  if (body.key === undefined || body.key === '') {
    if (!stored) return { error: 'Enter the API key.' };
    const moved = consoleUrl(stored.url) !== url || (stored.tls_verify && !tls_verify);
    if (moved) return { error: 'The address or certificate check changed, so enter the API key again.' };
    key = configOf(stored).key;
  } else {
    const k = typeof body.key === 'string' ? body.key.trim() : body.key;
    if (!apiKeyOk(k)) return { error: 'That doesn\'t look like a UniFi API key: copy it from the console again.' };
    key = k;
  }
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) || null : (stored?.name ?? null);
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : (stored?.enabled ?? true);
  const raw = body.unifi_site_id ?? stored?.unifi_site_id;
  const unifi_site_id = raw === undefined || raw === null || raw === '' ? null : unifiId(raw);
  if (raw && !unifi_site_id) return { error: 'Unknown UniFi site.' };
  return { site_id, name, url, key, tls_verify, enabled, unifi_site_id };
}

/** Test the address and key; the console's Network version and its sites. */
async function testForm(f: Form): Promise<{ version: string | null; sites: { id: string; name: string }[] }> {
  const c: UnifiConfig = { url: f.url, key: f.key, tlsVerify: f.tls_verify };
  return readConsoleInfo(c);
}

const message = (e: unknown) => {
  const m = (e as Error).message || 'The console could not be reached.';
  // Node's own wording for a self-signed certificate.
  if (/self[- ]signed|unable to verify|certificate/i.test(m)) return 'The console\'s certificate isn\'t one this server trusts. UniFi consoles use their own: leave "Check the certificate" off unless you\'ve given it one a browser trusts.';
  return m;
};

// GET /api/unifi/consoles
router.get('/consoles', async (req, res) => {
  const params: unknown[] = [];
  const rows = await query<ConsoleRow & { site_name: string | null }>(
    `SELECT c.*, s.name AS site_name, ${COUNTS} FROM unifi_consoles c LEFT JOIN sites s ON s.id = c.site_id
      WHERE TRUE${siteFilter(req, 'c.site_id', params)} ORDER BY s.name, c.name, c.id`, params);
  res.json(rows.map((r) => ({ ...consoleView(r), can_edit: isAdminOf(req, r.site_id) })));
});

// POST /api/unifi/consoles/test { url, key, tls_verify, id? } — reach the console; its sites.
router.post('/consoles/test', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const stored = body.id !== undefined ? await consoleFor(req, body.id) : undefined;
  if (body.id !== undefined && !stored) return res.status(404).json({ error: 'Console not found' });
  const f = parseForm(body, stored ?? undefined);
  if ('error' in f) return res.status(400).json({ error: f.error });
  if (!isAdminOf(req, stored?.site_id ?? f.site_id)) return res.status(403).json({ error: 'Only a site admin can add a UniFi console.' });
  try {
    res.json(await testForm(f));
  } catch (e) {
    res.status(502).json({ error: message(e) });
  }
});

// POST /api/unifi/consoles
router.post('/consoles', async (req, res) => {
  const f = parseForm((req.body ?? {}) as Record<string, unknown>);
  if ('error' in f) return res.status(400).json({ error: f.error });
  if (!isAdminOf(req, f.site_id)) return res.status(403).json({ error: 'Only a site admin can add a UniFi console.' });
  let info;
  try { info = await testForm(f); } catch (e) { return res.status(502).json({ error: message(e) }); }
  const site = f.unifi_site_id ? info.sites.find((s) => s.id === f.unifi_site_id) : info.sites.length === 1 ? info.sites[0] : null;
  if (!site) return res.status(400).json({ error: info.sites.length ? 'Pick which of the console\'s sites to add.' : 'The console has no sites.', sites: info.sites });
  const exists = await queryOne(`SELECT id FROM unifi_consoles WHERE url = $1 AND unifi_site_id = $2`, [f.url, site.id]);
  if (exists) return res.status(409).json({ error: 'That console\'s site is already added.' });
  const row = await queryOne<ConsoleRow>(
    `INSERT INTO unifi_consoles (site_id, name, url, unifi_site_id, unifi_site_name, key_encrypted, tls_verify, enabled, app_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [f.site_id, f.name, f.url, site.id, site.name, encrypt(f.key), f.tls_verify, f.enabled, info.version]);
  if (!row) return res.status(500).json({ error: 'Could not save the console.' });
  console.log(`[UniFi] console ${row.id} added (${logSafe(f.url)}, site ${logSafe(site.name)})`);
  // The first read, so its devices are there when the page reloads.
  const read = await runConsole(row, { withConfig: true });
  res.status(201).json({ ...consoleView(row), read });
});

// PUT /api/unifi/consoles/:id
router.put('/consoles/:id', async (req, res) => {
  const stored = await consoleFor(req, req.params.id);
  if (!stored || !isAdminOf(req, stored.site_id)) return res.status(404).json({ error: 'Console not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const f = parseForm(body, stored);
  if ('error' in f) return res.status(400).json({ error: f.error });
  if (f.site_id !== stored.site_id && !isAdminOf(req, f.site_id)) return res.status(403).json({ error: 'You can\'t move it to that site.' });
  // A new address or key is tested before it's kept.
  if (f.url !== stored.url || body.key) {
    try {
      const info = await testForm(f);
      if (!info.sites.some((s) => s.id === stored.unifi_site_id)) return res.status(400).json({ error: 'That console doesn\'t have this UniFi site.' });
    } catch (e) { return res.status(502).json({ error: message(e) }); }
  }
  const row = await queryOne<ConsoleRow>(
    `UPDATE unifi_consoles SET site_id = $2, name = $3, url = $4, key_encrypted = $5, tls_verify = $6, enabled = $7 WHERE id = $1 RETURNING *`,
    [stored.id, f.site_id, f.name, f.url, encrypt(f.key), f.tls_verify, f.enabled]);
  res.json(consoleView(row!));
});

// DELETE /api/unifi/consoles/:id — its devices and clients go with it.
router.delete('/consoles/:id', async (req, res) => {
  const stored = await consoleFor(req, req.params.id);
  if (!stored || !isAdminOf(req, stored.site_id)) return res.status(404).json({ error: 'Console not found' });
  await query(`DELETE FROM unifi_consoles WHERE id = $1`, [stored.id]);
  res.status(204).end();
});

// POST /api/unifi/consoles/:id/read — read it now.
router.post('/consoles/:id/read', async (req, res) => {
  const stored = await consoleFor(req, req.params.id);
  if (!stored || !canWriteIn(req, stored.site_id)) return res.status(404).json({ error: 'Console not found' });
  res.json(await runConsole(stored, { withConfig: true }));
});

/** A device row with its console and site, for lists. */
type DeviceListRow = DeviceRow & { console_name: string | null; console_url: string; site_id: number; site_name: string | null; snmp_source_id: number | null };

const DEVICE_SELECT = `
  SELECT d.*, c.name AS console_name, c.url AS console_url, c.site_id, s.name AS site_name,
         -- The same device added over SNMP: at its address, or with it among
         -- the addresses SNMP reads off it (a gateway's WAN address, say).
         (SELECT MIN(cs.id) FROM client_ip_sources cs
           WHERE cs.site_id = c.site_id AND d.ip IS NOT NULL
             AND (lower(cs.address) = lower(d.ip)
                  OR EXISTS (SELECT 1 FROM gateway_networks n WHERE n.source_id = cs.id AND host(n.gateway) = d.ip))) AS snmp_source_id
    FROM unifi_devices d JOIN unifi_consoles c ON c.id = d.console_id LEFT JOIN sites s ON s.id = c.site_id`;

function deviceView(d: DeviceListRow) {
  return {
    id: d.id, console_id: d.console_id, console_name: d.console_name || d.console_url, site_id: d.site_id, site_name: d.site_name,
    unifi_id: d.unifi_id, mac: d.mac, ip: d.ip, name: d.name, model: d.model, role: d.role, state: d.state, online: d.online,
    quiet: d.quiet, firmware: d.firmware, firmware_updatable: d.firmware_updatable, uplink_unifi_id: d.uplink_unifi_id,
    ports: d.ports, radios: d.radios, lags: d.lags, stats: d.stats, clients: d.clients, seen_at: d.seen_at,
    online_changed_at: d.online_changed_at, snmp_source_id: d.snmp_source_id,
  };
}

// GET /api/unifi/devices — every UniFi device in the sites in view.
router.get('/devices', async (req, res) => {
  const params: unknown[] = [];
  const rows = await query<DeviceListRow>(`${DEVICE_SELECT} WHERE c.enabled${siteFilter(req, 'c.site_id', params)} ORDER BY d.name, d.id`, params);
  res.json(rows.map(deviceView));
});

async function deviceFor(req: Request, id: unknown): Promise<DeviceListRow | null> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const params: unknown[] = [n];
  return queryOne<DeviceListRow>(`${DEVICE_SELECT} WHERE d.id = $1${siteFilter(req, 'c.site_id', params)}`, params);
}

// GET /api/unifi/devices/:id — one device: where it hangs, what hangs off it, its clients.
router.get('/devices/:id', async (req, res) => {
  const d = await deviceFor(req, req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  const [family, clients, managed] = await Promise.all([
    query<{ id: number; unifi_id: string; name: string; role: string; online: boolean; uplink_unifi_id: string | null }>(
      `SELECT id, unifi_id, name, role, online, uplink_unifi_id FROM unifi_devices
        WHERE console_id = $1 AND (unifi_id = $2 OR uplink_unifi_id = $3) ORDER BY name`,
      [d.console_id, d.uplink_unifi_id ?? '', d.unifi_id]),
    query<{ mac: string; ip: string | null; name: string | null; wired: boolean; connected_at: string | null; client_id: number | null; custom_name: string | null }>(
      `SELECT u.mac, u.ip, u.name, u.wired, u.connected_at,
              (SELECT MIN(cl.id) FROM clients cl JOIN devices md ON md.id = cl.device_id
                WHERE md.site_id = $3 AND LOWER(cl.mac_address) = u.mac) AS client_id,
              (SELECT cl.custom_name FROM clients cl JOIN devices md ON md.id = cl.device_id
                WHERE md.site_id = $3 AND LOWER(cl.mac_address) = u.mac AND cl.custom_name IS NOT NULL LIMIT 1) AS custom_name
         FROM unifi_clients u WHERE u.console_id = $1 AND u.uplink_unifi_id = $2 ORDER BY COALESCE(u.name, u.mac)`,
      [d.console_id, d.unifi_id, d.site_id]),
    // A MikroTik that sees this device as a neighbour: where it plugs in.
    query<{ device_id: number; device_name: string; port: string | null }>(
      `SELECT DISTINCT ON (t.from_device_id) t.from_device_id AS device_id, md.name AS device_name, t.from_interface AS port
         FROM topology_links t JOIN devices md ON md.id = t.from_device_id
        WHERE md.site_id = $1 AND t.to_device_id IS NULL
          AND (($2::text IS NOT NULL AND LOWER(t.neighbor_mac) = $2) OR ($3::text IS NOT NULL AND t.neighbor_address = $3))
        ORDER BY t.from_device_id, t.discovered_at DESC`,
      [d.site_id, d.mac, d.ip]).catch(() => []),
  ]);
  res.json({
    ...deviceView(d),
    parent: family.find((f) => f.unifi_id === d.uplink_unifi_id) ?? null,
    children: family.filter((f) => f.uplink_unifi_id === d.unifi_id),
    connected_clients: clients,
    seen_by: managed,
    can_act: canWriteIn(req, d.site_id),
  });
});

// GET /api/unifi/consoles/:id — the console, its site's configuration, devices and clients.
router.get('/consoles/:id', async (req, res) => {
  const c = await consoleFor(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'Console not found' });
  const [counts, devices, clients] = await Promise.all([
    queryOne<{ devices: number; online: number; clients: number }>(`SELECT ${COUNTS} FROM unifi_consoles c WHERE c.id = $1`, [c.id]),
    query<DeviceListRow>(`${DEVICE_SELECT} WHERE d.console_id = $1 ORDER BY d.name`, [c.id]),
    query<{ mac: string; ip: string | null; name: string | null; wired: boolean; connected_at: string | null; device_name: string | null; device_id: number | null; client_id: number | null }>(
      `SELECT u.mac, u.ip, u.name, u.wired, u.connected_at, d.name AS device_name, d.id AS device_id,
              (SELECT MIN(cl.id) FROM clients cl JOIN devices md ON md.id = cl.device_id
                WHERE md.site_id = $2 AND LOWER(cl.mac_address) = u.mac) AS client_id
         FROM unifi_clients u LEFT JOIN unifi_devices d ON d.console_id = u.console_id AND d.unifi_id = u.uplink_unifi_id
        WHERE u.console_id = $1 ORDER BY COALESCE(u.name, u.mac)`, [c.id, c.site_id]),
  ]);
  res.json({
    ...consoleView({ ...c, ...counts }),
    can_edit: isAdminOf(req, c.site_id),
    can_read: canWriteIn(req, c.site_id),
    config: c.config,
    devices: devices.map(deviceView),
    clients,
  });
});

// ─── Actions ────────────────────────────────────────────────────────────────

/** "Review changes": what the action would send, as one step. */
function previewStep(con: ConsoleRow, d: DeviceRow, port?: number) {
  const r = actionRequest(con, d.unifi_id, port);
  return {
    action: port === undefined ? 'restart' : 'power-cycle',
    path: `UniFi API · POST ${r.path}`,
    host: new URL(con.url).host,
    params: { action: r.body.action },
    target: { name: d.name, ...(d.model ? { model: d.model } : {}), ...(d.ip ? { address: d.ip } : {}), ...(port === undefined ? {} : { port: String(port) }) },
    changes: [], unchanged: [],
    cli: `curl -k -X POST -H 'X-API-KEY: …' -H 'Content-Type: application/json' -d '${JSON.stringify(r.body)}' ${con.url}${r.path}`,
  };
}

async function actionTarget(req: Request, id: unknown): Promise<{ d: DeviceListRow; con: ConsoleRow } | { status: number; error: string }> {
  const d = await deviceFor(req, id);
  if (!d) return { status: 404, error: 'Device not found' };
  if (!canWriteIn(req, d.site_id)) return { status: 403, error: 'Write access denied for viewer role' };
  const con = await queryOne<ConsoleRow>(`SELECT * FROM unifi_consoles WHERE id = $1`, [d.console_id]);
  if (!con) return { status: 404, error: 'Console not found' };
  return { d, con };
}

// POST /api/unifi/devices/:id/restart
router.post('/devices/:id/restart', async (req, res) => {
  const t = await actionTarget(req, req.params.id);
  if ('error' in t) return res.status(t.status).json({ error: t.error });
  if (!t.d.online) return res.status(409).json({ error: `${t.d.name} is offline: the console can't restart it.` });
  const ctx = previewContext();
  if (ctx) { ctx.steps.push(previewStep(t.con, t.d)); return res.json({ ok: true }); }
  try {
    await sendAction(t.con, t.d.unifi_id);
    console.log(`[UniFi] ${logSafe(req.user?.username ?? '?')} restarted ${logSafe(t.d.name)} (console ${t.con.id})`);
    res.json({ message: `${t.d.name} is restarting. It'll be back in a minute or two.` });
  } catch (e) {
    res.status(502).json({ error: message(e) });
  }
});

// POST /api/unifi/devices/:id/ports/:idx/power-cycle
router.post('/devices/:id/ports/:idx/power-cycle', async (req, res) => {
  const idx = Number(req.params.idx);
  if (!Number.isInteger(idx) || idx < 0 || idx > 1024) return res.status(400).json({ error: 'Invalid port.' });
  const t = await actionTarget(req, req.params.id);
  if ('error' in t) return res.status(t.status).json({ error: t.error });
  if (!t.d.online) return res.status(409).json({ error: `${t.d.name} is offline.` });
  const port = (t.d.ports ?? []).find((p) => p.idx === idx);
  if (!port) return res.status(404).json({ error: `${t.d.name} has no port ${idx}.` });
  if (!port.poe?.enabled) return res.status(409).json({ error: `Port ${idx} doesn't supply PoE.` });
  const ctx = previewContext();
  if (ctx) { ctx.steps.push(previewStep(t.con, t.d, idx)); return res.json({ ok: true }); }
  try {
    await sendAction(t.con, t.d.unifi_id, idx);
    console.log(`[UniFi] ${logSafe(req.user?.username ?? '?')} power-cycled port ${idx} of ${logSafe(t.d.name)} (console ${t.con.id})`);
    res.json({ message: `PoE on port ${idx} is being power-cycled.` });
  } catch (e) {
    res.status(502).json({ error: message(e) });
  }
});

export default router;
