/**
 * UniFi consoles (1.2): read a console's own Network API, keep its adopted
 * devices and their clients, and send its two actions (restart a device,
 * power-cycle a PoE port). What the API answers is parsed in utils/unifi.ts.
 *
 * Each read lists the devices, then each online device's details and latest
 * statistics, then the connected clients. The site's networks, Wi-Fi, WANs,
 * VPN servers and firewall change rarely and are read every few reads.
 */
import { query, queryOne } from '../config/database';
import { decrypt } from '../utils/crypto';
import { logSafe } from '../utils/logSafe';
import { requestJson } from './dns/DnsLogService';
import { alertService } from './AlertService';
import { fillClientIps, fillClientNames } from './clientIpSources';
import {
  UNIFI_PAGE, UNIFI_MAX_ROWS, pageOf, parseAll, unifiDevice, unifiStats, unifiClient, unifiNetwork, unifiWifi,
  unifiZone, unifiPolicy, unifiNamed, unifiError, unifiId,
  type UnifiDevice, type UnifiStats, type UnifiClient, type UnifiSiteConfig, type UnifiRole,
} from '../utils/unifi';
import type { UnifiMapDevice } from '../utils/unifiTopology';

/** How to reach a console's API: decrypted, for one read or action. */
export interface UnifiConfig {
  url: string;
  key: string;
  tlsVerify: boolean;
}

/** A console as stored, its key still encrypted. */
export interface ConsoleRow {
  id: number;
  site_id: number;
  name: string | null;
  url: string;
  unifi_site_id: string;
  unifi_site_name: string | null;
  key_encrypted: string;
  tls_verify: boolean;
  enabled: boolean;
  app_version: string | null;
  config: UnifiSiteConfig | null;
  config_read_at: string | Date | null;
  last_read_at: string | Date | null;
  last_error: string | null;
  created_at: string | Date;
}

/** One device as stored. */
export interface DeviceRow {
  id: number;
  console_id: number;
  unifi_id: string;
  mac: string | null;
  ip: string | null;
  name: string;
  model: string | null;
  role: UnifiRole;
  state: string;
  online: boolean;
  quiet: boolean;
  firmware: string | null;
  firmware_updatable: boolean;
  uplink_unifi_id: string | null;
  ports: UnifiDevice['ports'];
  radios: UnifiDevice['radios'];
  lags: number[][];
  stats: UnifiStats | null;
  clients: number;
  first_seen_at: string | Date;
  seen_at: string | Date;
  online_changed_at: string | Date | null;
}

export const configOf = (r: Pick<ConsoleRow, 'url' | 'key_encrypted' | 'tls_verify'>): UnifiConfig => ({
  url: r.url, key: decrypt(r.key_encrypted), tlsVerify: r.tls_verify,
});

/** How long the site's configuration is kept before it's read again. */
const CONFIG_EVERY_MS = 5 * 60_000;
/** Devices read at once. */
const PARALLEL = 4;

const PRODUCT = 'UniFi console';

async function call(c: UnifiConfig, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  const r = await requestJson(`${c.url}/proxy/network/integration${path}`, {
    method, body, tlsVerify: c.tlsVerify, product: PRODUCT, headers: { 'X-API-KEY': c.key },
  });
  if (r.status < 200 || r.status > 299) throw new Error(unifiError(r.status));
  return r.body;
}

const get = (c: UnifiConfig, path: string) => call(c, 'GET', path);

/** Every row of a paged list. */
export async function listAll(c: UnifiConfig, path: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let offset = 0; offset < UNIFI_MAX_ROWS; offset += UNIFI_PAGE) {
    const page = pageOf(await get(c, `${path}${sep}offset=${offset}&limit=${UNIFI_PAGE}`));
    rows.push(...page.rows);
    if (page.rows.length < UNIFI_PAGE || (page.total !== null && rows.length >= page.total)) break;
  }
  return rows;
}

/** The console's Network version and its sites: the form's Test. */
export async function readConsoleInfo(c: UnifiConfig): Promise<{ version: string | null; sites: { id: string; name: string }[] }> {
  const info = await get(c, '/v1/info') as { applicationVersion?: unknown } | null;
  const sites = (await listAll(c, '/v1/sites'))
    .map((s) => {
      const o = s as { id?: unknown; name?: unknown; internalReference?: unknown };
      const id = unifiId(o.id);
      return id ? { id, name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 128) : String(o.internalReference ?? id) } : null;
    })
    .filter((s): s is { id: string; name: string } => !!s);
  return { version: typeof info?.applicationVersion === 'string' ? info.applicationVersion.slice(0, 32) : null, sites };
}

/** Run `fn` over the items, a few at a time. */
async function inBatches<T, R>(items: T[], fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PARALLEL) out.push(...await Promise.all(items.slice(i, i + PARALLEL).map(fn)));
  return out;
}

export interface ConsoleRead {
  /** listOnly: the details couldn't be read (offline), so ports, radios and uplink are the last kept. */
  devices: { device: UnifiDevice; stats: UnifiStats | null; listOnly: boolean }[];
  clients: UnifiClient[];
  config: UnifiSiteConfig | null;
}

/** One read of a console's site: devices, clients, and the configuration when asked. */
export async function readConsole(c: UnifiConfig, siteId: string, withConfig: boolean): Promise<ConsoleRead> {
  const site = `/v1/sites/${encodeURIComponent(siteId)}`;
  const listed = parseAll(await listAll(c, `${site}/devices`), unifiDevice);
  // The list has no ports, radios or uplink: a device's details have. An
  // offline one's are read only with the configuration, every few minutes:
  // they change only when someone changes the device.
  const devices = await inBatches(listed, async (d) => {
    if (!d.online && !withConfig) return { device: d, stats: null, listOnly: true };
    const id = encodeURIComponent(d.id);
    const [detail, stats] = await Promise.all([
      get(c, `${site}/devices/${id}`).then(unifiDevice).catch(() => null),
      d.online ? get(c, `${site}/devices/${id}/statistics/latest`).then(unifiStats).catch(() => null) : null,
    ]);
    return { device: detail ?? d, stats, listOnly: !detail };
  });
  const clients = parseAll(await listAll(c, `${site}/clients`), unifiClient);
  let config: UnifiSiteConfig | null = null;
  if (withConfig) {
    // Each part on its own: a console too old for one still gives the rest.
    const part = <T>(path: string, parse: (v: unknown) => T | null) =>
      listAll(c, `${site}/${path}`).then((rows) => parseAll(rows, parse)).catch(() => [] as T[]);
    const [networks, wifi, wans, vpnServers, zones, policies] = await Promise.all([
      part('networks', unifiNetwork), part('wifi/broadcasts', unifiWifi), part('wans', unifiNamed),
      part('vpn/servers', unifiNamed), part('firewall/zones', unifiZone), part('firewall/policies', unifiPolicy),
    ]);
    config = { networks, wifi, wans, vpnServers, zones, policies };
  }
  return { devices, clients, config };
}

/** An enabled SNMP device at this address in the site: it alerts for itself, so this doesn't again. */
async function snmpCovers(siteId: number, ip: string | null): Promise<boolean> {
  if (!ip) return false;
  const row = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM client_ip_sources cs
      WHERE cs.enabled AND cs.site_id = $1
        AND (lower(cs.address) = lower($2) OR EXISTS (SELECT 1 FROM gateway_networks n WHERE n.source_id = cs.id AND host(n.gateway) = $2))`,
    [siteId, ip]).catch(() => null);
  return (row?.n ?? 0) > 0;
}

/**
 * Keep what a read found: each device, offline and back-online alerts, the
 * clients, and the addresses and names they give the site's clients.
 */
export async function storeConsole(con: ConsoleRow, read: ConsoleRead): Promise<{ devices: number; clients: number; filled: number }> {
  const before = new Map((await query<DeviceRow>(`SELECT * FROM unifi_devices WHERE console_id = $1`, [con.id]))
    .map((d) => [d.unifi_id, d]));
  const perDevice = new Map<string, number>();
  for (const cl of read.clients) if (cl.uplinkId) perDevice.set(cl.uplinkId, (perDevice.get(cl.uplinkId) ?? 0) + 1);

  for (const entry of read.devices) {
    const d = entry.device;
    const listOnly = entry.listOnly;
    const prev = before.get(d.id);
    // Offline when first seen: no alerts until it has been online once.
    const quiet = prev ? (prev.quiet && !d.online) : !d.online;
    const changed = prev && prev.online !== d.online;
    await query(
      `INSERT INTO unifi_devices (console_id, unifi_id, mac, ip, name, model, role, state, online, quiet, firmware, firmware_updatable,
                                  uplink_unifi_id, ports, radios, lags, stats, clients, seen_at, online_changed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16::jsonb, $17::jsonb, $18, NOW(), NULL)
       ON CONFLICT (console_id, unifi_id) DO UPDATE SET
         mac = EXCLUDED.mac, ip = EXCLUDED.ip, name = EXCLUDED.name, model = EXCLUDED.model, role = EXCLUDED.role,
         state = EXCLUDED.state, online = EXCLUDED.online, quiet = EXCLUDED.quiet, firmware = EXCLUDED.firmware,
         firmware_updatable = EXCLUDED.firmware_updatable, clients = EXCLUDED.clients, seen_at = NOW(),
         -- The list has no ports, radios or uplink: keep the last details read.
         uplink_unifi_id = CASE WHEN $19 THEN unifi_devices.uplink_unifi_id ELSE EXCLUDED.uplink_unifi_id END,
         ports = CASE WHEN $19 THEN unifi_devices.ports ELSE EXCLUDED.ports END,
         radios = CASE WHEN $19 THEN unifi_devices.radios ELSE EXCLUDED.radios END,
         lags = CASE WHEN $19 THEN unifi_devices.lags ELSE EXCLUDED.lags END,
         stats = CASE WHEN EXCLUDED.online THEN EXCLUDED.stats ELSE NULL END,
         online_changed_at = CASE WHEN unifi_devices.online <> EXCLUDED.online THEN NOW() ELSE unifi_devices.online_changed_at END`,
      [con.id, d.id, d.mac, d.ip, d.name, d.model, d.role, d.state, d.online, quiet, d.firmware, d.firmwareUpdatable,
        d.uplinkId, JSON.stringify(d.ports), JSON.stringify(d.radios), JSON.stringify(d.lags),
        entry.stats ? JSON.stringify(entry.stats) : null, perDevice.get(d.id) ?? 0, listOnly]);
    if (changed && !prev.quiet && !(await snmpCovers(con.site_id, d.ip))) {
      const key = `device_${d.online ? 'online' : 'offline'}:unifi:${con.id}:${d.id}`;
      const msg = d.online ? `${d.name} is online again (UniFi).` : `${d.name} is offline (its UniFi console reports ${d.state.toLowerCase().replace(/_/g, ' ')}).`;
      await alertService.dispatch(d.online ? 'device_online' : 'device_offline', msg, { siteId: con.site_id, deviceName: d.name, cooldownKey: key })
        .catch((e) => console.warn(`[UniFi] alert for ${logSafe(d.name)}: ${(e as Error).message}`));
    }
  }
  // A device the console no longer has adopted is gone.
  const ids = read.devices.map((e) => e.device.id);
  await query(`DELETE FROM unifi_devices WHERE console_id = $1 AND NOT (unifi_id = ANY($2::text[]))`, [con.id, ids]);

  await query(`DELETE FROM unifi_clients WHERE console_id = $1`, [con.id]);
  if (read.clients.length) {
    await query(
      `INSERT INTO unifi_clients (console_id, mac, ip, name, wired, uplink_unifi_id, connected_at)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::boolean[], $6::text[], $7::timestamptz[])
       ON CONFLICT (console_id, mac) DO NOTHING`,
      [con.id, read.clients.map((c) => c.mac), read.clients.map((c) => c.ip), read.clients.map((c) => c.name),
        read.clients.map((c) => c.wired), read.clients.map((c) => c.uplinkId), read.clients.map((c) => c.connectedAt)]);
  }
  // Addresses and names for the clients MikroTik devices see.
  const ips = new Map(read.clients.filter((c) => c.ip && !c.ip.includes(':')).map((c) => [c.mac, c.ip!]));
  const names = new Map(read.clients.filter((c) => c.name && c.name.toLowerCase() !== c.mac).map((c) => [c.mac, c.name!]));
  const filled = await fillClientIps(con.site_id, ips, 'unifi').catch(() => 0);
  await fillClientNames(con.site_id, names).catch(() => 0);
  return { devices: read.devices.length, clients: read.clients.length, filled };
}

/** Read one console and keep what it gave; an error is kept on the row. */
export async function runConsole(con: ConsoleRow, opts: { withConfig?: boolean } = {}): Promise<{ devices: number; clients: number; filled: number; error?: string }> {
  const lastConfig = con.config_read_at ? new Date(con.config_read_at).getTime() : 0;
  const withConfig = opts.withConfig ?? (!con.config || Date.now() - lastConfig > CONFIG_EVERY_MS);
  try {
    const cfg = configOf(con);
    const read = await readConsole(cfg, con.unifi_site_id, withConfig);
    const out = await storeConsole(con, read);
    const version = withConfig ? (await readConsoleInfo(cfg).catch(() => null))?.version ?? con.app_version : con.app_version;
    if (con.last_error && con.last_read_at) await consoleAlert(con, null);
    await query(
      `UPDATE unifi_consoles SET last_read_at = NOW(), last_error = NULL, app_version = $2,
              config = COALESCE($3::jsonb, config), config_read_at = CASE WHEN $3::jsonb IS NULL THEN config_read_at ELSE NOW() END
        WHERE id = $1`,
      [con.id, version, read.config ? JSON.stringify(read.config) : null]);
    return out;
  } catch (e) {
    const error = (e as Error).message.slice(0, 300);
    if (!con.last_error && con.last_read_at) await consoleAlert(con, error);
    await query(`UPDATE unifi_consoles SET last_read_at = NOW(), last_error = $2 WHERE id = $1`, [con.id, error]).catch(() => undefined);
    return { devices: 0, clients: 0, filled: 0, error };
  }
}

async function consoleAlert(con: ConsoleRow, error: string | null): Promise<void> {
  const name = con.name || con.url;
  const key = `unifi-console:${con.id}`;
  await (error
    ? alertService.dispatch('device_offline', `The UniFi console ${name} isn't answering (${error}). Its devices show as last read.`, { siteId: con.site_id, deviceName: name, cooldownKey: `device_offline:${key}` })
    : alertService.dispatch('device_online', `The UniFi console ${name} is answering again.`, { siteId: con.site_id, deviceName: name, cooldownKey: `device_online:${key}` })
  ).catch(() => undefined);
}

let running = false;

/** Every enabled console, one after another; the poller calls this every minute. */
export async function runAllConsoles(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const rows = await query<ConsoleRow>(`SELECT * FROM unifi_consoles WHERE enabled ORDER BY id`).catch(() => []);
    for (const r of rows) await runConsole(r);
  } finally {
    running = false;
  }
}

// ─── Actions ────────────────────────────────────────────────────────────────

/** Where an action goes and what it sends, for "Review changes" and the log. */
export function actionRequest(con: Pick<ConsoleRow, 'url' | 'unifi_site_id'>, deviceUnifiId: string, port?: number):
  { url: string; path: string; body: { action: string } } {
  const path = `/proxy/network/integration/v1/sites/${encodeURIComponent(con.unifi_site_id)}/devices/${encodeURIComponent(deviceUnifiId)}`
    + (port === undefined ? '/actions' : `/interfaces/ports/${port}/actions`);
  return { url: con.url, path, body: { action: port === undefined ? 'RESTART' : 'POWER_CYCLE' } };
}

/** Restart a device, or power-cycle one of its PoE ports. */
export async function sendAction(con: ConsoleRow, deviceUnifiId: string, port?: number): Promise<void> {
  const req = actionRequest(con, deviceUnifiId, port);
  const c = configOf(con);
  await call(c, 'POST', req.path.replace('/proxy/network/integration', ''), req.body);
}

// ─── The map ────────────────────────────────────────────────────────────────

/** The UniFi devices of these sites (null: every site), for the topology map; a gateway's WAN names. */
export async function siteUnifiDevices(siteIds: number[] | null): Promise<(UnifiMapDevice & { model: string | null; wans: string[]; quiet: boolean })[]> {
  const rows = await query<{ id: number; unifi_id: string; console_id: number; name: string; role: UnifiRole; online: boolean; quiet: boolean;
    mac: string | null; ip: string | null; uplink_unifi_id: string | null; model: string | null; wans: string[] | null }>(
    `SELECT d.id, d.unifi_id, d.console_id, d.name, d.role, d.online, d.quiet, d.mac, d.ip, d.uplink_unifi_id, d.model,
            (SELECT array_agg(w->>'name') FROM jsonb_array_elements(COALESCE(c.config->'wans', '[]'::jsonb)) w) AS wans
       FROM unifi_devices d JOIN unifi_consoles c ON c.id = d.console_id
      WHERE c.enabled ${siteIds ? 'AND c.site_id = ANY($1::int[])' : ''}
      ORDER BY d.id`, siteIds ? [siteIds] : []).catch(() => []);
  return rows.map((r) => ({
    id: r.id, unifiId: r.unifi_id, consoleId: r.console_id, name: r.name, role: r.role, online: r.online, quiet: r.quiet,
    mac: r.mac, ip: r.ip, uplinkUnifiId: r.uplink_unifi_id, model: r.model, wans: (r.wans ?? []).filter(Boolean),
  }));
}

// ─── Clients ────────────────────────────────────────────────────────────────

export interface UnifiSighting { device_id: number | null; device_name: string | null; role: UnifiRole | null; wired: boolean; ip: string | null }

/** Where UniFi consoles in these sites (null: all) see these clients, by MAC (lower case). */
export async function unifiSightings(macs: string[], siteIds: number[] | null): Promise<Map<string, UnifiSighting>> {
  const list = [...new Set(macs.map((m) => m.toLowerCase()))];
  if (!list.length) return new Map();
  const params: unknown[] = [list];
  if (siteIds) params.push(siteIds);
  const rows = await query<UnifiSighting & { mac: string }>(
    `SELECT DISTINCT ON (u.mac) u.mac, u.wired, u.ip, d.id AS device_id, d.name AS device_name, d.role
       FROM unifi_clients u JOIN unifi_consoles c ON c.id = u.console_id
       LEFT JOIN unifi_devices d ON d.console_id = u.console_id AND d.unifi_id = u.uplink_unifi_id
      WHERE c.enabled AND u.mac = ANY($1::text[]) ${siteIds ? 'AND c.site_id = ANY($2::int[])' : ''}
      ORDER BY u.mac, u.seen_at DESC`, params).catch(() => []);
  return new Map(rows.map(({ mac, ...s }) => [mac, s]));
}

/** Clients UniFi consoles in these sites see that no MikroTik device there does. */
export async function unifiOnlyCount(siteIds: number[] | null): Promise<number> {
  const params: unknown[] = siteIds ? [siteIds] : [];
  const row = await queryOne<{ n: number }>(
    `SELECT COUNT(DISTINCT u.mac)::int AS n
       FROM unifi_clients u JOIN unifi_consoles c ON c.id = u.console_id
      WHERE c.enabled ${siteIds ? 'AND c.site_id = ANY($1::int[])' : ''}
        AND NOT EXISTS (SELECT 1 FROM clients cl JOIN devices md ON md.id = cl.device_id
                         WHERE md.site_id = c.site_id AND LOWER(cl.mac_address) = u.mac)
        AND NOT EXISTS (SELECT 1 FROM unifi_devices ud WHERE ud.mac = u.mac)`, params).catch(() => null);
  return row?.n ?? 0;
}
