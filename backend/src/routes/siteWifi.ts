/**
 * Site Wi-Fi (1.2): the site's SSIDs, kept here, and written by MTM onto each
 * access point's own radios, one AP at a time under Change Guard
 * (utils/siteWifi has the why and the how).
 *
 * The list is the site's: anyone who sees the site reads it, an operator there
 * changes it. Passwords go to operators only, as on the Radios page.
 */
import { Router, type Request } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, roleAtLeast, roleInSite, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps } from '../services/changeGuard/partialApply';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { radioDeviceSql } from '../services/mikrotik/capsman';
import { encrypt, decrypt } from '../utils/crypto';
import { maskSecretsForReadOnly } from '../utils/redactSecrets';
import { settleWithConcurrency, FLEET_ACTION_CONCURRENCY } from '../utils/concurrency';
import {
  parseSiteWifiNetwork, parseSiteWifiRadioSettings, planSiteWifi, NO_RADIO_SETTINGS,
  type SiteWifiLive, type SiteWifiNetwork, type SiteWifiPlan, type SiteWifiPrimaryInput, type SiteWifiRadioSettings, type SiteWifiWidth,
} from '../utils/siteWifi';
import { parseOriginal } from '../utils/siteWifiPrimary';
import { captureSnapshot, resolveManagementPath } from '../services/changeGuard/pathModel';
import type { GuardDevice } from '../services/changeGuard/ChangeGuard';
import { siteWifiInstall } from '../services/siteWifiInstall';

const router = Router();
router.use(requireAuth);
// The apply names its access point in ?deviceId=.
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));
// Belt and braces: viewers and read-only tokens never get a password.
router.use(maskSecretsForReadOnly);

interface NetRow {
  id: number; site_id: number; ssid: string; passphrase_encrypted: string;
  band: SiteWifiNetwork['band']; vlan_id: number | null; security: SiteWifiNetwork['security'];
}

const toNetwork = (r: NetRow): SiteWifiNetwork =>
  ({ id: r.id, ssid: r.ssid, passphrase: decrypt(r.passphrase_encrypted), band: r.band, vlanId: r.vlan_id, security: r.security });

async function siteNetworks(siteId: number): Promise<SiteWifiNetwork[]> {
  return (await query<NetRow>(`SELECT * FROM site_wifi_networks WHERE site_id = $1 ORDER BY id`, [siteId])).map(toNetwork);
}

async function radioSettings(siteId: number): Promise<SiteWifiRadioSettings> {
  const r = await queryOne<{
    width_2ghz: SiteWifiWidth | null; width_5ghz: SiteWifiWidth | null;
    band_steering: boolean; roam_signal: number | null; channels_2ghz: 'spread' | null; avoid_dfs: boolean;
    fast_roaming: boolean; allow_unii4: boolean; primary_2ghz_id: number | null; primary_5ghz_id: number | null;
  }>(`SELECT width_2ghz, width_5ghz, band_steering, roam_signal, channels_2ghz, avoid_dfs, fast_roaming, allow_unii4,
             primary_2ghz_id, primary_5ghz_id FROM site_wifi_settings WHERE site_id = $1`, [siteId]);
  return r
    ? {
      width2ghz: r.width_2ghz, width5ghz: r.width_5ghz, bandSteering: r.band_steering,
      roamSignal: r.roam_signal, channels2ghz: r.channels_2ghz, avoidDfs: r.avoid_dfs,
      fastRoaming: r.fast_roaming, allowUnii4: r.allow_unii4, primary2ghz: r.primary_2ghz_id, primary5ghz: r.primary_5ghz_id,
    }
    : NO_RADIO_SETTINGS;
}

const radioView = (r: SiteWifiRadioSettings) => ({
  width_2ghz: r.width2ghz, width_5ghz: r.width5ghz, band_steering: r.bandSteering,
  roam_signal: r.roamSignal, channels_2ghz: r.channels2ghz, avoid_dfs: r.avoidDfs,
  fast_roaming: r.fastRoaming, allow_unii4: r.allowUnii4, primary_2ghz: r.primary2ghz, primary_5ghz: r.primary5ghz,
});

/**
 * What this AP has of its own for the radios' SSIDs (#705): whether it keeps
 * them, and what each radio had before. The records hold passwords, so they go
 * to the planner and nowhere else.
 */
async function primaryInput(deviceId: number): Promise<SiteWifiPrimaryInput> {
  const own = await queryOne<{ keep_primary: boolean }>(`SELECT keep_primary FROM site_wifi_aps WHERE device_id = $1`, [deviceId]);
  const rows = await query<{ radio: string; settings_encrypted: string }>(`SELECT radio, settings_encrypted FROM site_wifi_originals WHERE device_id = $1`, [deviceId]);
  const read = (sealed: string) => { try { return parseOriginal(decrypt(sealed)); } catch { return null; } };
  return { keep: own?.keep_primary === true, originals: Object.fromEntries(rows.map((r) => [r.radio, read(r.settings_encrypted)])) };
}

/**
 * What else a change to a radio's own SSID must not cut: the way the manager
 * reaches the AP, and other managed devices connected through that SSID.
 */
async function readRadioUse(ap: DeviceRow, live: SiteWifiLive): Promise<void> {
  try {
    const guard = ap as unknown as GuardDevice;
    const path = resolveManagementPath(await captureSnapshot(guard), guard);
    live.management = path.ingressPort
      ? { ports: [path.ingressPort, path.ingressBond, path.mgmtInterface, path.mgmtParent].filter((p): p is string => !!p) }
      : null;
  } catch {
    live.management = null;
  }
  const radios = new Set(live.interfaces.filter((i) => !i['master-interface']).map((i) => i['name']));
  const on = (live.registrations ?? []).filter((r) => radios.has(r['interface']) && r['mac-address']);
  if (!on.length) { live.managedPeers = []; return; }
  const siteId = (ap as unknown as { site_id: number | null }).site_id;
  const known = await query<{ mac: string; name: string | null }>(
    `SELECT UPPER(i.mac_address) AS mac, CASE WHEN d.site_id = $3 THEN d.name END AS name
       FROM interfaces i JOIN devices d ON d.id = i.device_id
      WHERE UPPER(i.mac_address) = ANY($1::text[]) AND i.device_id <> $2`,
    [on.map((r) => r['mac-address'].toUpperCase()), ap.id, siteId]);
  live.managedPeers = on.flatMap((r) => known.filter((k) => k.mac === r['mac-address'].toUpperCase())
    .map((k) => ({ radio: r['interface'], name: k.name ?? 'another managed device' })));
}

/** The site's access points, by name: their order spreads 2.4 GHz channels. */
async function siteAps(siteId: number): Promise<DeviceRow[]> {
  return query<DeviceRow>(`SELECT * FROM devices WHERE site_id = $1 AND ${radioDeviceSql()} ORDER BY name, id`, [siteId]);
}

const roleHere = (req: Request, siteId: number) => (req.user ? roleInSite(req.user, siteId) : null);
const canWriteSite = (req: Request, siteId: number) => roleAtLeast(roleHere(req, siteId), 'operator');

/** The site in ?site_id= or the body, if it exists and the account sees it. */
async function siteOf(req: Request): Promise<number | null> {
  const id = strictId(req.query.site_id ?? (req.body as { site_id?: unknown } | undefined)?.site_id);
  if (!id || !roleHere(req, id)) return null;
  return (await queryOne(`SELECT 1 FROM sites WHERE id = $1`, [id])) ? id : null;
}

// GET /api/site-wifi?site_id= — the site's networks.
router.get('/', async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  const write = canWriteSite(req, siteId);
  const networks = await siteNetworks(siteId);
  const radio = await radioSettings(siteId);
  res.json({
    site_id: siteId,
    can_write: write,
    radio: radioView(radio),
    networks: networks.map((n) => ({
      id: n.id, ssid: n.ssid, band: n.band, vlan_id: n.vlanId, security: n.security,
      ...(write ? { passphrase: n.passphrase } : {}),
    })),
  });
});

// POST /api/site-wifi { site_id, ssid, passphrase, band, vlan_id, security }
router.post('/', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: 'Site Wi-Fi needs the operator role on the site.' });
  const p = parseSiteWifiNetwork(req.body);
  if ('error' in p) return res.status(400).json({ error: p.error });
  const n = p.network;
  if (await queryOne(`SELECT 1 FROM site_wifi_networks WHERE site_id = $1 AND ssid = $2`, [siteId, n.ssid])) {
    return res.status(409).json({ error: `The site already has ${n.ssid}.` });
  }
  const row = await queryOne<{ id: number }>(
    `INSERT INTO site_wifi_networks (site_id, ssid, passphrase_encrypted, band, vlan_id, security, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [siteId, n.ssid, encrypt(n.passphrase), n.band, n.vlanId, n.security, req.user?.username ?? null]);
  res.status(201).json({ id: row!.id });
});

// PUT /api/site-wifi/radio { site_id, width_2ghz, width_5ghz, band_steering,
// roam_signal, channels_2ghz, avoid_dfs, fast_roaming, allow_unii4,
// primary_2ghz, primary_5ghz } — the site's radio and roaming settings; an
// empty width or channel leaves the radios as they are. primary_*: the id of
// the network on the radios themselves (#705). null: none; left out: unchanged,
// so a script that doesn't know them can't bring the old SSIDs back.
router.put('/radio', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: 'Site Wi-Fi needs the operator role on the site.' });
  const p = parseSiteWifiRadioSettings(req.body);
  if ('error' in p) return res.status(400).json({ error: p.error });
  const v = p.settings;
  const body = req.body as { primary_2ghz?: unknown; primary_5ghz?: unknown };
  if (body.primary_2ghz === undefined || body.primary_5ghz === undefined) {
    const now = await radioSettings(siteId);
    if (body.primary_2ghz === undefined) v.primary2ghz = now.primary2ghz;
    if (body.primary_5ghz === undefined) v.primary5ghz = now.primary5ghz;
  }
  const nets = await query<{ id: number; ssid: string; band: SiteWifiNetwork['band'] }>(`SELECT id, ssid, band FROM site_wifi_networks WHERE site_id = $1`, [siteId]);
  for (const [id, band, label] of [[v.primary2ghz, '2ghz', '2.4 GHz'], [v.primary5ghz, '5ghz', '5 GHz']] as const) {
    if (id === null) continue;
    const n = nets.find((x) => x.id === id);
    if (!n) return res.status(400).json({ error: `The network for the ${label} radios' own SSID isn't on this site's list.` });
    // Left out of the request and moved to the other band since: not this save's problem.
    if (n.band !== 'both' && n.band !== band && body[`primary_${band}`] !== undefined) return res.status(400).json({ error: `${n.ssid} isn't on ${label}, so it can't be the ${label} radios' own SSID.` });
  }
  await query(
    `INSERT INTO site_wifi_settings (site_id, width_2ghz, width_5ghz, band_steering, roam_signal, channels_2ghz, avoid_dfs, fast_roaming, allow_unii4, updated_by, primary_2ghz_id, primary_5ghz_id, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
     ON CONFLICT (site_id) DO UPDATE SET width_2ghz = EXCLUDED.width_2ghz, width_5ghz = EXCLUDED.width_5ghz,
       band_steering = EXCLUDED.band_steering, roam_signal = EXCLUDED.roam_signal, channels_2ghz = EXCLUDED.channels_2ghz,
       avoid_dfs = EXCLUDED.avoid_dfs, fast_roaming = EXCLUDED.fast_roaming, allow_unii4 = EXCLUDED.allow_unii4,
       primary_2ghz_id = EXCLUDED.primary_2ghz_id, primary_5ghz_id = EXCLUDED.primary_5ghz_id,
       updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [siteId, v.width2ghz, v.width5ghz, v.bandSteering, v.roamSignal, v.channels2ghz, v.avoidDfs, v.fastRoaming, v.allowUnii4, req.user?.username ?? null, v.primary2ghz, v.primary5ghz]);
  res.json({ ok: true });
});

// PUT /api/site-wifi/ap?deviceId= { keep_primary } — this access point keeps
// its radios' own SSIDs, whatever the site chose (#705). A setting only: Apply
// brings the radios in line.
router.put('/ap', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const keep = (req.body as { keep_primary?: unknown } | undefined)?.keep_primary;
  if (typeof keep !== 'boolean') return res.status(400).json({ error: 'keep_primary is true or false.' });
  if (!(await queryOne(`SELECT 1 FROM devices WHERE id = $1 AND ${radioDeviceSql()}`, [deviceId]))) return res.status(404).json({ error: 'Access point not found' });
  await query(
    `INSERT INTO site_wifi_aps (device_id, keep_primary, updated_by, updated_at) VALUES ($1,$2,$3,NOW())
     ON CONFLICT (device_id) DO UPDATE SET keep_primary = EXCLUDED.keep_primary, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [deviceId, keep, req.user?.username ?? null]);
  res.json({ ok: true });
});

async function ownNetwork(req: Request): Promise<NetRow | null> {
  const id = strictId(req.params.id);
  if (!id) return null;
  const row = await queryOne<NetRow>(`SELECT * FROM site_wifi_networks WHERE id = $1`, [id]);
  return row && roleHere(req, row.site_id) ? row : null;
}

// PUT /api/site-wifi/:id — an empty password keeps the stored one.
router.put('/:id', requireWrite, async (req, res) => {
  const row = await ownNetwork(req);
  if (!row) return res.status(404).json({ error: 'Network not found' });
  if (!canWriteSite(req, row.site_id)) return res.status(403).json({ error: 'Site Wi-Fi needs the operator role on the site.' });
  const p = parseSiteWifiNetwork(req.body, { passphrase: decrypt(row.passphrase_encrypted) });
  if ('error' in p) return res.status(400).json({ error: p.error });
  const n = p.network;
  if (await queryOne(`SELECT 1 FROM site_wifi_networks WHERE site_id = $1 AND ssid = $2 AND id <> $3`, [row.site_id, n.ssid, row.id])) {
    return res.status(409).json({ error: `The site already has ${n.ssid}.` });
  }
  await query(
    `UPDATE site_wifi_networks SET ssid=$2, passphrase_encrypted=$3, band=$4, vlan_id=$5, security=$6, updated_at=NOW() WHERE id=$1`,
    [row.id, n.ssid, encrypt(n.passphrase), n.band, n.vlanId, n.security]);
  res.json({ ok: true });
});

// DELETE /api/site-wifi/:id — the list only; Apply takes the SSIDs off the APs.
router.delete('/:id', requireWrite, async (req, res) => {
  const row = await ownNetwork(req);
  if (!row) return res.status(404).json({ error: 'Network not found' });
  if (!canWriteSite(req, row.site_id)) return res.status(403).json({ error: 'Site Wi-Fi needs the operator role on the site.' });
  await query(`DELETE FROM site_wifi_networks WHERE id = $1`, [row.id]);
  res.json({ ok: true });
});

/** What the page shows for one AP: the plan without its writes and records (they carry passwords). */
function planView(plan: SiteWifiPlan) {
  return {
    bridge: plan.bridge, filtering: plan.filtering, blocked: plan.blocked, cells: plan.cells,
    removals: plan.removals, radio_changes: plan.radioChanges, roam_rules: plan.roamRules, primary: plan.primary, cautions: plan.cautions, steps: plan.steps.map((s) => s.description),
  };
}

async function readPlan(ap: DeviceRow, networks: SiteWifiNetwork[], radio: SiteWifiRadioSettings, apIndex: number): Promise<{ plan: SiteWifiPlan; pkg: string; qcomAc: boolean; keep: boolean } | { error: string }> {
  const c = new DeviceCollector(ap);
  try {
    await c.connect();
    const live = await c.readSiteWifi();
    if (!live) return { error: 'It has no Wi-Fi.' };
    const own = await primaryInput(ap.id);
    const install = await siteWifiInstall();
    let plan = planSiteWifi(networks, live, install, radio, apIndex, own);
    if (plan.needsPath) {
      await readRadioUse(ap, live);
      plan = planSiteWifi(networks, live, install, radio, apIndex, own);
    }
    return { plan, pkg: live.pkg, qcomAc: live.qcomAc, keep: own.keep };
  } catch (err) {
    return { error: (err as Error).message };
  } finally {
    c.disconnect();
  }
}

// GET /api/site-wifi/aps?site_id= — every access point in the site, read live,
// with what Apply would change on it.
router.get('/aps', async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  const networks = await siteNetworks(siteId);
  const radio = await radioSettings(siteId);
  const aps = await siteAps(siteId);
  const settled = await settleWithConcurrency(aps, FLEET_ACTION_CONCURRENCY, async (ap) => {
    const base = { id: ap.id, name: ap.name as string, model: (ap.model as string | null) ?? null, status: ap.status as string };
    if (ap.status !== 'online') return { ...base, error: 'Offline.' };
    try {
      const r = await readPlan(ap, networks, radio, aps.indexOf(ap));
      if ('error' in r) return { ...base, error: r.error };
      return { ...base, pkg: r.pkg, qcom_ac: r.qcomAc, keep_primary: r.keep, ...planView(r.plan) };
    } catch (err) {
      return { ...base, error: (err as Error).message };
    }
  });
  res.json({ aps: settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : [])) });
});

// POST /api/site-wifi/apply?deviceId= — bring one access point in line with
// its site's list. Under Change Guard, and previewable.
router.post('/apply', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const ap = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1 AND ${radioDeviceSql()}`, [deviceId]);
  if (!ap) return res.status(404).json({ error: 'Access point not found' });
  const siteId = (ap as unknown as { site_id: number | null }).site_id;
  if (!siteId) return res.status(400).json({ error: `${ap.name} isn't in a site.` });
  const networks = await siteNetworks(siteId);
  const apIndex = (await siteAps(siteId)).findIndex((a) => a.id === ap.id);
  const r = await readPlan(ap, networks, await radioSettings(siteId), Math.max(apIndex, 0));
  if ('error' in r) return res.status(502).json({ error: `Couldn't read ${ap.name}: ${r.error}` });
  const { plan } = r;
  if (plan.blocked) return res.status(409).json({ error: `${ap.name}: ${plan.blocked}` });
  if (plan.steps.length === 0) return res.json({ message: `${ap.name} already matches the site's Wi-Fi.`, steps: [] });

  await withGuardedChange(deviceId, req, res,
    { kind: 'wireless.site-wifi', summary: `Site Wi-Fi on ${ap.name}: ${plan.steps.length} change${plan.steps.length === 1 ? '' : 's'}`, change: plan.change, timeoutSec: 120 },
    async (c) => {
      // What the radios had goes on record before anything is written: losing
      // it after the change would leave nothing to put back. If the change
      // doesn't stand, the record is stale and never used.
      for (const [name, original] of Object.entries(plan.record)) {
        await query(
          `INSERT INTO site_wifi_originals (device_id, radio, settings_encrypted, recorded_by) VALUES ($1,$2,$3,$4)
           ON CONFLICT (device_id, radio) DO UPDATE SET settings_encrypted = EXCLUDED.settings_encrypted, recorded_by = EXCLUDED.recorded_by, recorded_at = NOW()`,
          [deviceId, name, encrypt(JSON.stringify(original)), req.user?.username ?? null]);
      }
      await applySteps(plan.steps, (s) => c.writeSiteWifi(s.command, s.params));
      const blocked = plan.cells.filter((x) => x.state === 'blocked');
      const warnings = [...blocked.map((x) => `${x.radio}: ${x.notes.join(' ')}`),
        ...plan.radioChanges.filter((w) => w.state === 'blocked').map((w) => w.note!),
        ...plan.primary.filter((w) => w.state === 'blocked').map((w) => w.note!)];
      return {
        message: `${ap.name} now has the site's Wi-Fi.`,
        steps: plan.steps.map((s) => s.description),
        ...(warnings.length ? { warnings } : {}),
      };
    },
    async (c) => { await c.collectWirelessInterfaces().catch(() => {}); },
    {
      commit: async ({ stands }) => {
        if (stands && plan.forget.length) await query(`DELETE FROM site_wifi_originals WHERE device_id = $1 AND radio = ANY($2::text[])`, [deviceId, plan.forget]);
      },
    });
});

export default router;
