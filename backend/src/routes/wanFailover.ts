/**
 * WAN failover (#654): set up, edit and remove a main uplink with a backup
 * on one router, under Change Guard and previewable (Review changes). The
 * plan is utils/wanFailover.ts; which uplink is in use comes from the poll
 * (services/wanFailover.ts). The device is in ?deviceId=.
 */
import { Router, type Request, type Response } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps } from '../services/changeGuard/partialApply';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { previewContext } from '../utils/previewContext';
import { invalidateWanFailoverCache } from '../services/wanFailover';
import {
  activeUplink, hasFailoverItems, isHostIpv4, WF_TAG, parseWanFailover, planWanFailover, planWanFailoverRemoval, pointToPoint, routeInterface,
  type WfDisabledRoute, type WfInput, type WfLive,
} from '../utils/wanFailover';

const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface FailoverRow {
  device_id: number; config: WfInput; disabled_routes: WfDisabledRoute[];
  state: string | null; uplink: string | null; state_since: string | null; checked_at: string | null;
  created_by: string | null; created_at: string; updated_at: string;
}

const errText = (err: unknown) => (err as Error)?.message ?? String(err);
const yes = (v: string | undefined) => v === 'true' || v === 'yes';
const getDevice = (id: number) => queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
const getFailover = (id: number) => queryOne<FailoverRow>(`SELECT * FROM wan_failover WHERE device_id = $1`, [id]);

async function withDevice<T>(d: DeviceRow, fn: (c: DeviceCollector) => Promise<T>): Promise<T> {
  const c = new DeviceCollector(d);
  try { await c.connect(); return await fn(c); } finally { c.disconnect(); }
}

/** The device in ?deviceId=, or a reply sent and null. */
async function deviceOf(req: Request, res: Response): Promise<DeviceRow | null> {
  const id = strictId(req.query.deviceId);
  if (!id) { res.status(400).json({ error: 'deviceId query param is required' }); return null; }
  const d = await getDevice(id);
  if (!d) { res.status(404).json({ error: 'Device not found' }); return null; }
  return d;
}

/** Routes switched off earlier and now, once each. */
function mergeDisabled(a: WfDisabledRoute[], b: WfDisabledRoute[]): WfDisabledRoute[] {
  const out = [...a];
  for (const r of b) if (!out.some((x) => x.id === r.id)) out.push(r);
  return out;
}

// GET /api/wan-failover?deviceId= — the setup and which uplink is in use, with recent switchovers.
router.get('/', async (req, res) => {
  const id = strictId(req.query.deviceId);
  if (!id) return res.status(400).json({ error: 'deviceId query param is required' });
  const row = await getFailover(id);
  if (!row) return res.json({ config: null });
  const history = await query<{ at: string; state: string; previous: string | null; gateway: string | null }>(
    `SELECT at, state, previous, gateway FROM wan_failover_events WHERE device_id = $1 ORDER BY at DESC, id DESC LIMIT 20`, [id]);
  return res.json({
    config: row.config, disabled_routes: row.disabled_routes,
    state: row.state, uplink: row.uplink, state_since: row.state_since, checked_at: row.checked_at,
    created_by: row.created_by, updated_at: row.updated_at, history,
  });
});

// GET /api/wan-failover/facts?deviceId= — what the form offers: interfaces, their addresses, the default routes now.
router.get('/facts', async (req, res) => {
  const d = await deviceOf(req, res); if (!d) return;
  let live: WfLive;
  try { live = await withDevice(d, (c) => c.readWanFailover()); } catch (err) { return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` }); }
  const defaults = live.routes.filter((r) => r['dst-address'] === '0.0.0.0/0' && (!r['routing-table'] || r['routing-table'] === 'main'));
  const current = activeUplink(defaults, { mainInterface: '', backupInterface: '' }, live.addresses).route;
  const bridged = new Set(live.bridgePorts.filter((p) => !yes(p.disabled)).map((p) => p.interface));
  // A VLAN (an ISP's tagged fiber) or a bond can be an uplink; a bridge, radio or loopback can't.
  const skip = /^(bridge|loopback|wifi|wlan|cap|veth|vrrp)/;
  return res.json({
    ros_major: live.rosMajor,
    interfaces: live.interfaces
      .filter((i) => !skip.test(String(i.type ?? '')) && i.name !== 'lo')
      .map((i) => ({
        name: i.name, type: i.type ?? null, running: yes(i.running), disabled: yes(i.disabled),
        bridged: bridged.has(i.name),
        point_to_point: pointToPoint(i.type, i.name),
        addresses: live.addresses.filter((a) => (a['actual-interface'] || a.interface) === i.name && !yes(a.disabled)).map((a) => a.address),
        dhcp: live.dhcpClients.some((c) => c.interface === i.name && !yes(c.disabled)),
        dhcp_gateway: live.dhcpClients.find((c) => c.interface === i.name && !yes(c.disabled))?.gateway ?? null,
      })),
    default_routes: defaults.map((r) => ({
      gateway: r.gateway ?? '', distance: r.distance ?? '', interface: routeInterface(r, live.addresses),
      active: yes(r.active), disabled: yes(r.disabled), dynamic: yes(r.dynamic), comment: r.comment ?? '',
    })),
    // The uplink in use now: a good first guess for the main one.
    suggestion: current && !yes(current.dynamic) && !String(current.comment ?? '').startsWith(WF_TAG)
      ? { mainInterface: routeInterface(current, live.addresses), mainGateway: isHostIpv4(String(current.gateway ?? '').split('%')[0]) ? String(current.gateway).split('%')[0] : '' }
      : null,
    dns_servers: live.dnsServers,
    mtm_items: hasFailoverItems(live),
  });
});

// POST /api/wan-failover/plan?deviceId= — the problems, warnings and steps for the form, inline. Reads only.
router.post('/plan', requireWrite, async (req, res) => {
  const d = await deviceOf(req, res); if (!d) return;
  const parsed = parseWanFailover(req.body);
  if ('error' in parsed) return res.json({ problems: [parsed.error], field: parsed.field, warnings: [], steps: [] });
  try {
    const plan = await withDevice(d, async (c) => planWanFailover(parsed.input, await c.readWanFailover(parsed.input.probes)));
    return res.json({ problems: plan.problems, warnings: plan.warnings, steps: plan.steps.map((s) => s.description) });
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  }
});

// POST /api/wan-failover/apply?deviceId= { mainInterface, mainGateway, backupInterface, backupGateway, probes, backupDistance }
// Set up or edit. Under Change Guard (a wrong route can cut the router off), and previewable.
router.post('/apply', requireWrite, async (req, res) => {
  const d = await deviceOf(req, res); if (!d) return;
  const parsed = parseWanFailover(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error, field: parsed.field });
  const { input } = parsed;
  const existing = await getFailover(d.id);
  let live: WfLive;
  try { live = await withDevice(d, (c) => c.readWanFailover(input.probes)); } catch (err) { return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` }); }
  const plan = planWanFailover(input, live);
  if (plan.problems.length) return res.status(400).json({ error: plan.problems.join(' '), problems: plan.problems, warnings: plan.warnings });
  const disabled = mergeDisabled(existing?.disabled_routes ?? [], plan.disables);
  const save = async () => {
    if (previewContext()) return;
    await query(
      `INSERT INTO wan_failover (device_id, config, disabled_routes, created_by) VALUES ($1, $2::jsonb, $3::jsonb, $4)
       ON CONFLICT (device_id) DO UPDATE SET config = EXCLUDED.config, disabled_routes = EXCLUDED.disabled_routes, updated_at = NOW()`,
      [d.id, JSON.stringify(input), JSON.stringify(disabled), req.user?.username ?? null]);
    invalidateWanFailoverCache();
  };
  if (!plan.steps.length) {
    await save();
    return res.json({ message: `${d.name} already has this failover set up.`, steps: [], warnings: plan.warnings });
  }
  await withGuardedChange(d.id, req, res,
    {
      kind: 'wan-failover.apply',
      summary: `WAN failover on ${d.name}: main ${input.mainInterface}, backup ${input.backupInterface}`,
      requireProtection: true,
    },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeWanFailover(s.command, s.params));
      return { message: existing ? `Failover on ${d.name} is updated.` : `Failover is set up on ${d.name}.`, steps: plan.steps.map((s) => s.description), warnings: plan.warnings };
    },
    undefined,
    {
      // Recorded once the outcome is known. An uncertain one is recorded
      // too: if it stands, the routes it switched off must be known to put
      // them back later. One being undone keeps the record as it was.
      commit: async ({ reverting }) => { if (!reverting) await save(); },
    });
});

// POST /api/wan-failover/remove?deviceId= — put back the routes setup switched off and remove what it added.
router.post('/remove', requireWrite, async (req, res) => {
  const d = await deviceOf(req, res); if (!d) return;
  const existing = await getFailover(d.id);
  let live: WfLive;
  try { live = await withDevice(d, (c) => c.readWanFailover(existing?.config.probes ?? [])); } catch (err) { return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` }); }
  if (!existing && !hasFailoverItems(live)) return res.status(404).json({ error: `${d.name} has no WAN failover set up by MikroMan.` });
  const plan = planWanFailoverRemoval(live, existing?.config ?? null, existing?.disabled_routes ?? []);
  const forget = async () => {
    if (previewContext()) return;
    await query(`DELETE FROM wan_failover WHERE device_id = $1`, [d.id]);
    await query(`DELETE FROM wan_failover_events WHERE device_id = $1`, [d.id]);
    invalidateWanFailoverCache();
  };
  if (!plan.steps.length) {
    await forget();
    return res.json({ message: `${d.name} has nothing of the failover setup left.`, steps: [], warnings: plan.warnings });
  }
  await withGuardedChange(d.id, req, res,
    { kind: 'wan-failover.remove', summary: `Remove WAN failover from ${d.name}`, requireProtection: true },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeWanFailover(s.command, s.params));
      return { message: `Failover is removed from ${d.name}.`, steps: plan.steps.map((s) => s.description), warnings: plan.warnings };
    },
    undefined,
    {
      // The record holds the routes setup switched off: forgotten only once the
      // removal stands, never while the device may still put the failover back.
      commit: async ({ stands }) => {
        if (stands) { await forget(); return; }
        return { warnings: [...plan.warnings, `MikroMan keeps its record of the failover until the removal is confirmed: remove it again once ${d.name} has settled.`] };
      },
    });
});

export default router;
