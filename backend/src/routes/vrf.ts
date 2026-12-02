/**
 * VRFs on a router (#484, from Ron): the VRFs and their interfaces, each
 * VRF's routes, and the routes that leak between them. Adding, changing and
 * removing a VRF runs under Change Guard and can be reviewed first; routes
 * are added on the Routes tab, where the gateway can resolve in another VRF.
 */
import { Router, type Request, type Response } from 'express';
import { queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { leaks, managementInterface, placeBefore, vrfProblem, vrfViews, type VrfInput } from '../utils/vrf';

const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

type Live = Awaited<ReturnType<DeviceCollector['readVrf']>>;

async function load(req: Request, res: Response): Promise<{ device: DeviceRow; live: Live } | null> {
  const id = strictId(req.query.deviceId);
  if (!id) { res.status(400).json({ error: 'deviceId query param is required' }); return null; }
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!device) { res.status(404).json({ error: 'Device not found' }); return null; }
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    return { device, live: await c.readVrf() };
  } catch (err) {
    res.status(502).json({ error: `Couldn't read ${device.name}: ${(err as Error).message}` });
    return null;
  } finally {
    c.disconnect();
  }
}

function parseInput(body: unknown): VrfInput {
  const b = (body ?? {}) as Record<string, unknown>;
  return {
    name: typeof b.name === 'string' ? b.name.trim() : '',
    interfaces: Array.isArray(b.interfaces) ? [...new Set(b.interfaces.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))] : [],
    disabled: b.disabled === true,
  };
}

// GET /api/vrf?deviceId= — the VRFs in order, interfaces, each VRF's routes and the leaks.
router.get('/', async (req, res) => {
  const r = await load(req, res); if (!r) return;
  const views = vrfViews(r.live.vrfs);
  const mgmt = managementInterface(r.live.addresses, r.device.ip_address);
  return res.json({
    vrfs: views,
    interfaces: r.live.interfaces.filter((i) => i.disabled !== 'true').map((i) => ({ name: i.name, type: i.type ?? null })),
    management_interface: mgmt,
    routes: r.live.routes.map((x) => ({
      id: x['.id'], dst: x['dst-address'], gateway: x.gateway ?? null, immediate_gw: x['immediate-gw'] ?? null,
      table: x['routing-table'] || 'main', distance: x.distance ?? null, active: x.active === 'true',
      dynamic: x.dynamic === 'true', connected: x.connect === 'true', disabled: x.disabled === 'true', comment: x.comment ?? null,
    })),
    leaks: leaks(r.live.routes, views),
    services: r.live.services.filter((s) => s.disabled !== 'true').map((s) => ({ name: s.name, vrf: s.vrf || 'main' })),
  });
});

// POST /api/vrf?deviceId= { name, interfaces, disabled? } — a VRF, above main.
router.post('/', requireWrite, async (req, res) => {
  const input = parseInput(req.body);
  const r = await load(req, res); if (!r) return;
  const problem = vrfProblem(input, r.live.vrfs, r.live.interfaces.map((i) => i.name), managementInterface(r.live.addresses, r.device.ip_address));
  if (problem) return res.status(400).json({ error: problem });
  const before = placeBefore(r.live.vrfs);
  await withGuardedChange(r.device.id, req, res,
    { kind: 'vrf.add', summary: `Add VRF ${input.name} (${input.interfaces.join(', ')})` },
    async (c) => {
      await c.addVrf({ name: input.name, interfaces: input.interfaces.join(','), ...(input.disabled ? { disabled: 'yes' } : {}), ...(before ? { 'place-before': before } : {}) });
      return { message: `VRF ${input.name} added, with ${input.interfaces.join(', ')}. Its routing table is ${input.name}.` };
    });
});

// PUT /api/vrf/:itemId?deviceId= { name, interfaces, disabled } — change one; `move_above_main` puts a shadowed one back above main.
router.put('/:itemId', requireWrite, async (req, res) => {
  const input = parseInput(req.body);
  const r = await load(req, res); if (!r) return;
  const row = r.live.vrfs.find((v) => v['.id'] === req.params.itemId);
  if (!row) return res.status(404).json({ error: 'That VRF is no longer on the router. Refresh and try again.' });
  if (row.name === 'main' || row.builtin === 'true') return res.status(400).json({ error: 'The built-in main VRF can\'t be changed here.' });
  const problem = vrfProblem(input, r.live.vrfs, r.live.interfaces.map((i) => i.name), managementInterface(r.live.addresses, r.device.ip_address), row['.id']);
  if (problem) return res.status(400).json({ error: problem });
  const shadowed = vrfViews(r.live.vrfs).find((v) => v.id === row['.id'])?.shadowed;
  const main = placeBefore(r.live.vrfs);
  await withGuardedChange(r.device.id, req, res,
    { kind: 'vrf.set', summary: `Change VRF ${row.name}` },
    async (c) => {
      const params: Record<string, string> = {};
      if (input.name !== row.name) params.name = input.name;
      if (input.interfaces.join(',') !== (row.interfaces ?? '')) params.interfaces = input.interfaces.join(',');
      if (input.disabled !== (row.disabled === 'true')) params.disabled = input.disabled ? 'yes' : 'no';
      if (Object.keys(params).length) await c.setVrf(row['.id'], params);
      if (shadowed && main && req.body?.move_above_main === true) await c.moveVrf(row['.id'], main);
      return { message: `VRF ${input.name} changed.` };
    });
});

// DELETE /api/vrf/:itemId?deviceId= — its interfaces go back to main; its routes stay in a table nothing uses.
router.delete('/:itemId', requireWrite, async (req, res) => {
  const r = await load(req, res); if (!r) return;
  const row = r.live.vrfs.find((v) => v['.id'] === req.params.itemId);
  if (!row) return res.status(404).json({ error: 'That VRF is no longer on the router.' });
  if (row.name === 'main' || row.builtin === 'true') return res.status(400).json({ error: 'The built-in main VRF can\'t be removed.' });
  const routes = r.live.routes.filter((x) => (x['routing-table'] || 'main') === row.name && x.dynamic !== 'true').length;
  await withGuardedChange(r.device.id, req, res,
    { kind: 'vrf.remove', summary: `Remove VRF ${row.name}` },
    async (c) => {
      await c.removeVrf(row['.id']);
      return { message: `VRF ${row.name} removed: its interfaces are back in main.${routes ? ` Its ${routes} static route${routes === 1 ? ' is' : 's are'} left in the table ${row.name}; remove ${routes === 1 ? 'it' : 'them'} on the Routes tab.` : ''}` };
    });
});

export default router;
