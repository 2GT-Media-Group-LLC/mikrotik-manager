/**
 * Site VLANs (#662): a site's VLAN IDs and names, kept here, and put on any
 * of the site's devices' bridges, one device at a time under Change Guard
 * (utils/siteVlans has the why and the how).
 *
 * The list is the site's: anyone who sees the site reads it, an operator there
 * changes it and deploys it.
 */
import { Router, type Request } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, roleAtLeast, roleInSite, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps } from '../services/changeGuard/partialApply';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import {
  DEFAULT_VLAN, parseSiteVlan, parseDeploySpec, planSiteVlans, siteVlanCoverage, unnamed,
  type SiteVlan, type SiteVlanPlan, type DeploySpec,
} from '../utils/siteVlans';

const router = Router();
router.use(requireAuth);
// Plan and deploy name their device in ?deviceId=.
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface VlanRow { id: number; site_id: number; vlan_id: number; name: string; description: string | null }

const toVlan = (r: VlanRow): SiteVlan => ({ id: r.id, vlanId: r.vlan_id, name: r.name, description: r.description });
const view = (v: SiteVlan) => ({ id: v.id, vlan_id: v.vlanId, name: v.name, description: v.description });

async function siteVlans(siteId: number): Promise<SiteVlan[]> {
  return (await query<VlanRow>(`SELECT * FROM site_vlans WHERE site_id = $1 ORDER BY vlan_id`, [siteId])).map(toVlan);
}

const roleHere = (req: Request, siteId: number) => (req.user ? roleInSite(req.user, siteId) : null);
const canWriteSite = (req: Request, siteId: number) => roleAtLeast(roleHere(req, siteId), 'operator');
const NEEDS = 'Site VLANs need the operator role on the site.';

/** The site in ?site_id= or the body, if it exists and the account sees it. */
async function siteOf(req: Request): Promise<number | null> {
  const id = strictId(req.query.site_id ?? (req.body as { site_id?: unknown } | undefined)?.site_id);
  if (!id || !roleHere(req, id)) return null;
  return (await queryOne(`SELECT 1 FROM sites WHERE id = $1`, [id])) ? id : null;
}

// GET /api/site-vlans?site_id= — the list, how each device stands against it,
// and VLANs seen elsewhere in the site to add (IPAM, Site Wi-Fi, the devices).
router.get('/', async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  const vlans = await siteVlans(siteId);
  const devices = await query<{ id: number; name: string; device_type: string; status: string }>(
    `SELECT id, name, device_type, status FROM devices WHERE site_id = $1 ORDER BY name, id`, [siteId]);
  const rows = devices.length
    ? await query<{ device_id: number; vlan_id: number; name: string | null }>(
      `SELECT device_id, vlan_id, name FROM vlans WHERE device_id = ANY($1::int[])`, [devices.map((d) => d.id)])
    : [];
  const coverage = siteVlanCoverage(vlans, rows, devices.map((d) => d.id));

  // Suggestions: what the site already uses, not yet in the list.
  const have = new Set(vlans.map((v) => v.vlanId));
  const suggestions = new Map<number, { vlan_id: number; name: string | null; from: string[] }>();
  const suggest = (vlanId: number | null, name: string | null, from: string) => {
    if (!vlanId || have.has(vlanId)) return;
    const s = suggestions.get(vlanId) ?? { vlan_id: vlanId, name: null, from: [] };
    s.name ??= name && !unnamed(name, vlanId) ? name : null;
    if (!s.from.includes(from)) s.from.push(from);
    suggestions.set(vlanId, s);
  };
  for (const r of await query<{ vlan_id: number; name: string | null }>(
    `SELECT vlan_id, name FROM ipam_subnets WHERE site_id = $1 AND vlan_id IS NOT NULL ORDER BY vlan_id`, [siteId]).catch(() => [])) suggest(r.vlan_id, r.name, 'IPAM');
  for (const r of await query<{ vlan_id: number; ssid: string }>(
    `SELECT vlan_id, ssid FROM site_wifi_networks WHERE site_id = $1 AND vlan_id IS NOT NULL ORDER BY vlan_id`, [siteId]).catch(() => [])) suggest(r.vlan_id, r.ssid, 'Site Wi-Fi');
  for (const r of rows.sort((a, b) => a.vlan_id - b.vlan_id)) {
    if (r.vlan_id === DEFAULT_VLAN) continue;
    suggest(r.vlan_id, r.name, devices.find((d) => d.id === r.device_id)?.name ?? 'a device');
  }

  res.json({
    site_id: siteId,
    can_write: canWriteSite(req, siteId),
    vlans: vlans.map(view),
    devices,
    coverage,
    suggestions: [...suggestions.values()].sort((a, b) => a.vlan_id - b.vlan_id),
  });
});

// POST /api/site-vlans { site_id, vlan_id, name, description }
router.post('/', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: NEEDS });
  const v = parseSiteVlan(req.body ?? {});
  if ('error' in v) return res.status(400).json({ error: v.error });
  if (await queryOne(`SELECT 1 FROM site_vlans WHERE site_id = $1 AND vlan_id = $2`, [siteId, v.vlanId])) {
    return res.status(409).json({ error: `The site already has VLAN ${v.vlanId}.` });
  }
  const row = await queryOne<{ id: number }>(
    `INSERT INTO site_vlans (site_id, vlan_id, name, description) VALUES ($1,$2,$3,$4) RETURNING id`,
    [siteId, v.vlanId, v.name, v.description]);
  res.status(201).json({ id: row!.id });
});

// POST /api/site-vlans/import { site_id, vlans: [{ vlan_id, name, description }], overwrite }
// Several at once: from a device, from the suggestions, or copied from another
// site. A VLAN the site already has keeps its name unless `overwrite`.
router.post('/import', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: NEEDS });
  const raw = Array.isArray(req.body?.vlans) ? (req.body.vlans as Record<string, unknown>[]) : [];
  if (!raw.length || raw.length > 4094) return res.status(400).json({ error: 'Choose at least one VLAN' });
  const parsed: SiteVlan[] = [];
  for (const r of raw) {
    const v = parseSiteVlan(r ?? {});
    if ('error' in v) return res.status(400).json({ error: `VLAN ${String(r?.vlan_id ?? '?')}: ${v.error}` });
    parsed.push(v);
  }
  const overwrite = req.body?.overwrite === true;
  let added = 0; let renamed = 0; let kept = 0;
  for (const v of parsed) {
    const was = await queryOne<{ name: string; description: string | null }>(`SELECT name, description FROM site_vlans WHERE site_id = $1 AND vlan_id = $2`, [siteId, v.vlanId]);
    if (!was) {
      await query(`INSERT INTO site_vlans (site_id, vlan_id, name, description) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [siteId, v.vlanId, v.name, v.description]);
      added++;
    } else if (overwrite && (was.name !== v.name || (v.description !== null && was.description !== v.description))) {
      await query(`UPDATE site_vlans SET name = $3, description = COALESCE($4, description), updated_at = NOW() WHERE site_id = $1 AND vlan_id = $2`, [siteId, v.vlanId, v.name, v.description]);
      renamed++;
    } else {
      kept++;
    }
  }
  res.json({ added, renamed, kept });
});

async function ownVlan(req: Request): Promise<VlanRow | null> {
  const id = strictId(req.params.id);
  if (!id) return null;
  const row = await queryOne<VlanRow>(`SELECT * FROM site_vlans WHERE id = $1`, [id]);
  return row && roleHere(req, row.site_id) ? row : null;
}

// PUT /api/site-vlans/:id { vlan_id, name, description }
router.put('/:id', requireWrite, async (req, res) => {
  const row = await ownVlan(req);
  if (!row) return res.status(404).json({ error: 'VLAN not found' });
  if (!canWriteSite(req, row.site_id)) return res.status(403).json({ error: NEEDS });
  const v = parseSiteVlan(req.body ?? {});
  if ('error' in v) return res.status(400).json({ error: v.error });
  if (await queryOne(`SELECT 1 FROM site_vlans WHERE site_id = $1 AND vlan_id = $2 AND id <> $3`, [row.site_id, v.vlanId, row.id])) {
    return res.status(409).json({ error: `The site already has VLAN ${v.vlanId}.` });
  }
  await query(`UPDATE site_vlans SET vlan_id = $2, name = $3, description = $4, updated_at = NOW() WHERE id = $1`, [row.id, v.vlanId, v.name, v.description]);
  res.json({ ok: true });
});

// DELETE /api/site-vlans/:id — the list only; nothing is taken off the devices.
router.delete('/:id', requireWrite, async (req, res) => {
  const row = await ownVlan(req);
  if (!row) return res.status(404).json({ error: 'VLAN not found' });
  if (!canWriteSite(req, row.site_id)) return res.status(403).json({ error: NEEDS });
  await query(`DELETE FROM site_vlans WHERE id = $1`, [row.id]);
  res.json({ ok: true });
});

const planView = (p: SiteVlanPlan) => ({
  bridge: p.bridge, bridges: p.bridges, filtering: p.filtering, ports: p.ports, trunks: p.trunks,
  blocked: p.blocked, cells: p.cells, cautions: p.cautions, steps: p.steps.map((s) => s.description),
});

/** The device, if it's in the site; and the deploy as asked. */
async function deployOf(req: Request, body: Record<string, unknown>):
  Promise<{ device: DeviceRow; vlans: SiteVlan[]; spec: DeploySpec } | { status: number; error: string }> {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return { status: 400, error: 'deviceId query param is required' };
  const device = await queryOne<DeviceRow & { site_id: number | null }>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  if (!device) return { status: 404, error: 'Device not found' };
  const siteId = device.site_id;
  if (!siteId || !roleHere(req, siteId)) return { status: 400, error: `${device.name} isn't in a site.` };
  const vlans = await siteVlans(siteId);
  const spec = parseDeploySpec(body, vlans.map((v) => v.vlanId));
  if ('error' in spec) return { status: 400, error: spec.error };
  return { device, vlans, spec };
}

async function readPlan(device: DeviceRow, vlans: SiteVlan[], spec: DeploySpec): Promise<SiteVlanPlan | { error: string }> {
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    return planSiteVlans(vlans, await c.readSiteVlans(), spec);
  } catch (err) {
    return { error: (err as Error).message };
  } finally {
    c.disconnect();
  }
}

// GET /api/site-vlans/plan?deviceId=&spec={json} — what deploying would do,
// read live: the bridge, its ports and trunks, and each VLAN's change.
router.get('/plan', async (req, res) => {
  let body: Record<string, unknown>;
  try { body = JSON.parse(String(req.query.spec ?? '{}')) as Record<string, unknown>; } catch { return res.status(400).json({ error: 'spec must be JSON' }); }
  const d = await deployOf(req, body);
  if ('error' in d) return res.status(d.status).json({ error: d.error });
  const p = await readPlan(d.device, d.vlans, d.spec);
  if ('error' in p) return res.status(502).json({ error: `Couldn't read ${d.device.name}: ${p.error}` });
  res.json(planView(p));
});

// POST /api/site-vlans/apply?deviceId= { vlan_ids, bridge, ports } — put the
// chosen VLANs on one device. Under Change Guard, and previewable.
router.post('/apply', requireWrite, async (req, res) => {
  const d = await deployOf(req, req.body ?? {});
  if ('error' in d) return res.status(d.status).json({ error: d.error });
  const siteId = (d.device as unknown as { site_id: number }).site_id;
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: NEEDS });
  const plan = await readPlan(d.device, d.vlans, d.spec);
  if ('error' in plan) return res.status(502).json({ error: `Couldn't read ${d.device.name}: ${plan.error}` });
  if (plan.blocked) return res.status(409).json({ error: `${d.device.name}: ${plan.blocked}` });
  if (plan.steps.length === 0) return res.json({ message: `${d.device.name} already has these VLANs.`, steps: [], cells: plan.cells });

  await withGuardedChange(d.device.id, req, res,
    { kind: 'vlan.site', summary: `Site VLANs on ${d.device.name}: ${plan.steps.length} change${plan.steps.length === 1 ? '' : 's'}`, change: plan.change },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeSiteVlans(s.command, s.params));
      const blocked = plan.cells.filter((x) => x.state === 'blocked').map((x) => `VLAN ${x.vlanId}: ${x.notes.join(' ')}`);
      return {
        message: `${d.device.name}: ${plan.steps.length} change${plan.steps.length === 1 ? '' : 's'} made.`,
        steps: plan.steps.map((s) => s.description), warnings: [...blocked, ...plan.cautions], cells: plan.cells,
      };
    },
    async (c) => { await c.collectVlans().catch(() => {}); });
});

export default router;
