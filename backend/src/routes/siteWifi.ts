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
  type SiteWifiNetwork, type SiteWifiPlan, type SiteWifiRadioSettings, type SiteWifiWidth,
} from '../utils/siteWifi';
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
    fast_roaming: boolean; allow_unii4: boolean;
  }>(`SELECT width_2ghz, width_5ghz, band_steering, roam_signal, channels_2ghz, avoid_dfs, fast_roaming, allow_unii4 FROM site_wifi_settings WHERE site_id = $1`, [siteId]);
  return r
    ? {
      width2ghz: r.width_2ghz, width5ghz: r.width_5ghz, bandSteering: r.band_steering,
      roamSignal: r.roam_signal, channels2ghz: r.channels_2ghz, avoidDfs: r.avoid_dfs,
      fastRoaming: r.fast_roaming, allowUnii4: r.allow_unii4,
    }
    : NO_RADIO_SETTINGS;
}

const radioView = (r: SiteWifiRadioSettings) => ({
  width_2ghz: r.width2ghz, width_5ghz: r.width5ghz, band_steering: r.bandSteering,
  roam_signal: r.roamSignal, channels_2ghz: r.channels2ghz, avoid_dfs: r.avoidDfs,
  fast_roaming: r.fastRoaming, allow_unii4: r.allowUnii4,
});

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
// roam_signal, channels_2ghz, avoid_dfs, fast_roaming, allow_unii4 } — the site's radio and roaming
// settings; an empty width or channel leaves the radios as they are.
router.put('/radio', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: 'Site Wi-Fi needs the operator role on the site.' });
  const p = parseSiteWifiRadioSettings(req.body);
  if ('error' in p) return res.status(400).json({ error: p.error });
  const v = p.settings;
  await query(
    `INSERT INTO site_wifi_settings (site_id, width_2ghz, width_5ghz, band_steering, roam_signal, channels_2ghz, avoid_dfs, fast_roaming, allow_unii4, updated_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
     ON CONFLICT (site_id) DO UPDATE SET width_2ghz = EXCLUDED.width_2ghz, width_5ghz = EXCLUDED.width_5ghz,
       band_steering = EXCLUDED.band_steering, roam_signal = EXCLUDED.roam_signal, channels_2ghz = EXCLUDED.channels_2ghz,
       avoid_dfs = EXCLUDED.avoid_dfs, fast_roaming = EXCLUDED.fast_roaming, allow_unii4 = EXCLUDED.allow_unii4,
       updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [siteId, v.width2ghz, v.width5ghz, v.bandSteering, v.roamSignal, v.channels2ghz, v.avoidDfs, v.fastRoaming, v.allowUnii4, req.user?.username ?? null]);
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

/** What the page shows for one AP: the plan without its writes (they carry passwords). */
function planView(plan: SiteWifiPlan) {
  return {
    bridge: plan.bridge, filtering: plan.filtering, blocked: plan.blocked, cells: plan.cells,
    removals: plan.removals, radio_changes: plan.radioChanges, roam_rules: plan.roamRules, cautions: plan.cautions, steps: plan.steps.map((s) => s.description),
  };
}

async function readPlan(ap: DeviceRow, networks: SiteWifiNetwork[], radio: SiteWifiRadioSettings, apIndex: number): Promise<{ plan: SiteWifiPlan; pkg: string; qcomAc: boolean } | { error: string }> {
  const c = new DeviceCollector(ap);
  try {
    await c.connect();
    const live = await c.readSiteWifi();
    if (!live) return { error: 'It has no Wi-Fi.' };
    return { plan: planSiteWifi(networks, live, await siteWifiInstall(), radio, apIndex), pkg: live.pkg, qcomAc: live.qcomAc };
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
      return { ...base, pkg: r.pkg, qcom_ac: r.qcomAc, ...planView(r.plan) };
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
      await applySteps(plan.steps, (s) => c.writeSiteWifi(s.command, s.params));
      const blocked = plan.cells.filter((x) => x.state === 'blocked');
      const warnings = [...blocked.map((x) => `${x.radio}: ${x.notes.join(' ')}`),
        ...plan.radioChanges.filter((w) => w.state === 'blocked').map((w) => w.note!)];
      return {
        message: `${ap.name} now has the site's Wi-Fi.`,
        steps: plan.steps.map((s) => s.description),
        ...(warnings.length ? { warnings } : {}),
      };
    },
    async (c) => { await c.collectWirelessInterfaces().catch(() => {}); });
});

export default router;
