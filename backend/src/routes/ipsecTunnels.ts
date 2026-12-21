/**
 * Site-to-site IPsec tunnels (#469). The form reads each end's facts, asks
 * for a plan of both ends, then applies one end at a time, each under Change
 * Guard and previewable (Review changes). The table keeps which devices a
 * tunnel joins and the form's settings, never the pre-shared key.
 */
import { logSafe } from '../utils/logSafe';
import { Router, type Request, type Response } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, devicesDenied, strictId } from '../utils/siteAccess';
import { siteList } from '../utils/siteScope';
import { activeSite } from '../middleware/site';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps } from '../services/changeGuard/partialApply';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { cidrText, parseCidr } from '../utils/ipv4Renumber';
import { previewContext } from '../utils/previewContext';
import {
  applyOrder, externalSettings, linkName, parseIpsecTunnel, planIpsecEnd, tunnelWarnings,
  type IpsecEndKey, type IpsecEndPlan, type IpsecMode, type IpsecTunnelInput,
} from '../utils/ipsecSetup';

const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface TunnelRow {
  id: number;
  name: string;
  mode: IpsecMode;
  a_device_id: number | null;
  b_device_id: number | null;
  config: Omit<IpsecTunnelInput, 'psk'>;
  configured: Partial<Record<IpsecEndKey, boolean>>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const ENDS: IpsecEndKey[] = ['a', 'b'];
const errText = (err: unknown) => (err as Error)?.message ?? String(err);

async function device(id: number): Promise<DeviceRow | null> {
  return queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
}

async function tunnel(id: number): Promise<TunnelRow | null> {
  return queryOne<TunnelRow>(`SELECT * FROM ipsec_tunnels WHERE id = $1`, [id]);
}

/** The managed ends' device ids. */
const managedIds = (t: { a_device_id: number | null; b_device_id: number | null }) => [t.a_device_id, t.b_device_id].filter((x): x is number => x !== null);

/** The input from the request, the stored tunnel's name and mode kept when editing. */
async function parseRequest(req: Request, res: Response): Promise<{ input: IpsecTunnelInput; existing: TunnelRow | null } | null> {
  const id = req.body?.id === undefined || req.body?.id === null ? null : strictId(req.body.id);
  if (req.body?.id !== undefined && req.body?.id !== null && id === null) { res.status(400).json({ error: 'Malformed tunnel id' }); return null; }
  const existing = id === null ? null : await tunnel(id);
  if (id !== null && !existing) { res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' }); return null; }
  const parsed = parseIpsecTunnel(req.body, existing);
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return null; }
  const { input } = parsed;
  if (existing && (existing.a_device_id !== input.a.deviceId || existing.b_device_id !== input.b.deviceId)) {
    // A device deleted from MTM leaves null; the form can't swap ends.
    const same = ENDS.every((e) => existing[`${e}_device_id`] === null || existing[`${e}_device_id`] === input[e].deviceId);
    if (!same) { res.status(400).json({ error: 'A tunnel keeps its two ends. Remove it and set up a new one to join other devices.' }); return null; }
  }
  if (!existing) {
    const taken = await queryOne<{ id: number }>(`SELECT id FROM ipsec_tunnels WHERE name = $1`, [input.name]);
    if (taken) { res.status(409).json({ error: `A tunnel named ${input.name} already exists. Choose another name, or edit that one.` }); return null; }
  }
  // Both managed ends: the account must be able to change each.
  const ids = ENDS.map((e) => input[e].deviceId).filter((x): x is number => x !== null);
  const denied = await devicesDenied(req.user!, ids, 'operator');
  if (denied.length) { res.status(404).json({ error: 'Device not found' }); return null; }
  for (const e of ENDS) {
    const d = input[e].deviceId === null ? null : await device(input[e].deviceId!);
    if (input[e].deviceId !== null && !d) { res.status(404).json({ error: 'Device not found' }); return null; }
    if (d) input[e].name = d.name;
  }
  return { input, existing };
}

async function readEnd(d: DeviceRow, input: IpsecTunnelInput, end: IpsecEndKey) {
  const c = new DeviceCollector(d);
  const started = Date.now();
  let readMs: { settings: number; addressLists: number } | undefined;
  try {
    await c.connect();
    const live = await c.readIpsec(input.name, input[end].subnets, input[end === 'a' ? 'b' : 'a'].subnets);
    readMs = live.readMs;
    return live;
  } finally {
    c.disconnect();
    // How long a router took, and which part, for the slow ones (Discussion #85).
    const ms = Date.now() - started;
    if (ms > 10_000) {
      const parts = readMs ? ` (settings ${Math.round(readMs.settings / 1000)} s, address lists ${Math.round(readMs.addressLists / 1000)} s)` : '';
      console.log(`[ipsec] reading ${logSafe(d.name)} took ${Math.round(ms / 1000)} s${parts}`);
    }
  }
}

// GET /api/ipsec-tunnels — the tunnels MTM set up that the account can see,
// each end's state from the slow poll's tunnel list. With a site chosen, only
// the tunnels with an end in it (#605); one whose devices are both gone stays
// in every site, so it can still be removed.
router.get('/', async (req, res) => {
  const rows = await query<TunnelRow & { a_name: string | null; b_name: string | null; a_site: number | null; b_site: number | null; a_site_name: string | null; b_site_name: string | null }>(
    `SELECT t.*, da.name AS a_name, db.name AS b_name, da.site_id AS a_site, db.site_id AS b_site,
            sa.name AS a_site_name, sb.name AS b_site_name
       FROM ipsec_tunnels t
       LEFT JOIN devices da ON da.id = t.a_device_id
       LEFT JOIN devices db ON db.id = t.b_device_id
       LEFT JOIN sites sa ON sa.id = da.site_id
       LEFT JOIN sites sb ON sb.id = db.site_id
      ORDER BY t.name`);
  const sites = siteList(activeSite(req));
  const visible: typeof rows = [];
  for (const r of rows) {
    const ids = managedIds(r);
    if (sites && ids.length > 0 && ![r.a_site, r.b_site].some((s) => s !== null && sites.includes(Number(s)))) continue;
    if (ids.length === 0 || (await devicesDenied(req.user!, ids, 'viewer')).length < ids.length) visible.push(r);
  }
  const keys = visible.flatMap((r) => r.config.links.map((_, i) => `peer:${linkName(r.name, i)}`));
  const state = keys.length ? await query<{ device_id: number; tunnel_key: string; status: string; state: string; uptime: string | null; last_change_at: string; updated_at: string }>(
    `SELECT device_id, tunnel_key, status, state, uptime, last_change_at, updated_at FROM device_tunnels
      WHERE kind = 'ipsec' AND tunnel_key = ANY($1::text[])`, [keys]) : [];
  return res.json(visible.map((r) => ({
    id: r.id, name: r.name, mode: r.mode, configured: r.configured, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at,
    config: r.config,
    ends: ENDS.map((e) => {
      const deviceId = r[`${e}_device_id`];
      const external = r.config[e].deviceId === null;
      return {
        end: e, device_id: deviceId, name: external ? r.config[e].name : (r[`${e}_name`] ?? `${r.config[e].name} (deleted)`),
        external, deleted: !external && deviceId === null,
        // Its site's name, for the tunnel diagram (#660).
        site: external ? null : r[`${e}_site_name`] ?? null,
        links: r.config.links.map((_, i) => state.find((s) => s.device_id === deviceId && s.tunnel_key === `peer:${linkName(r.name, i)}`) ?? null),
      };
    }),
  })));
});

// GET /api/ipsec-tunnels/facts?deviceId= — what the form offers for a device:
// its internet-facing addresses, its other networks, and whether it can do route-based.
router.get('/facts', async (req, res) => {
  const id = strictId(req.query.deviceId);
  if (!id) return res.status(400).json({ error: 'deviceId query param is required' });
  const d = await device(id);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  const c = new DeviceCollector(d);
  try {
    await c.connect();
    const f = await c.readIpsecFacts();
    const yes = (v?: string) => v === 'true' || v === 'yes';
    // The default routes' interfaces, from "192.168.1.1%ether1" or a bare interface gateway.
    const routeIfaces = new Set<string>();
    for (const r of f.defaultRoutes) {
      if (yes(r.disabled)) continue;
      for (const g of [r['immediate-gw'], r.gateway]) {
        const m = /%(.+)$/.exec(g ?? '') ?? (/^[^\d.:][^,]*$/.test(g ?? '') ? [g, g] : null);
        if (m?.[1]) routeIfaces.add(m[1]);
      }
    }
    const wanIfaces = new Set([...f.wan, ...routeIfaces]);
    const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.)/.test(ip);
    const addrs = f.addresses.filter((a) => !yes(a.disabled) && !yes(a.invalid) && a.address);
    const wan = addrs.filter((a) => wanIfaces.has(a.interface)).map((a) => ({
      address: a.address.split('/')[0], interface: a.interface, private: isPrivate(a.address.split('/')[0]), dynamic: yes(a.dynamic),
    }));
    const networks = addrs
      // A tunnel's own link addresses aren't a site's network (IPsec #469, WireGuard #626).
      .filter((a) => !wanIfaces.has(a.interface) && !/^mtm (ipsec|wireguard) /.test(a.comment ?? '') && !a.address.endsWith('/32'))
      .map((a) => ({ network: cidrText(parseCidr(a.address)!), interface: a.interface }))
      .filter((n, i, all) => all.findIndex((x) => x.network === n.network) === i);
    return res.json({
      device_id: d.id, name: d.name, ros_version: (d as unknown as { ros_version?: string }).ros_version ?? null,
      management_ip: d.ip_address, wan, cloud_name: f.cloudName, networks,
    });
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  } finally {
    c.disconnect();
  }
});

// POST /api/ipsec-tunnels/plan — what each managed end would get, in the
// order they are applied, and the settings for an end outside MTM. Reads only.
router.post('/plan', requireWrite, async (req, res) => {
  const parsed = await parseRequest(req, res); if (!parsed) return;
  const { input } = parsed;
  const ends: Partial<Record<IpsecEndKey, IpsecEndPlan & { device_id: number; name: string }>> = {};
  const mgmt: Partial<Record<IpsecEndKey, string | null>> = {};
  // Both ends read at once: a router with long address lists or routing
  // tables can take a minute or two to answer (Discussion #85).
  await Promise.all(ENDS.map(async (e) => {
    const id = input[e].deviceId;
    if (id === null) return;
    const d = (await device(id))!;
    mgmt[e] = d.ip_address;
    try {
      ends[e] = { device_id: id, name: d.name, ...planIpsecEnd(input.name, input, e, await readEnd(d, input, e)) };
    } catch (err) {
      ends[e] = { device_id: id, name: d.name, steps: [], warnings: [], problems: [`Couldn't read ${d.name}: ${errText(err)}`] };
    }
  }));
  const { order, warnings } = applyOrder(input, mgmt);
  const external = ENDS.find((e) => input[e].deviceId === null) ?? null;
  return res.json({
    name: input.name, order, warnings: [...tunnelWarnings(input), ...warnings], ends,
    external: external ? { end: external, name: input[external].name, settings: externalSettings(input, external) } : null,
  });
});

/** The tunnel's row after one end has been applied or removed. */
async function saveEnd(input: IpsecTunnelInput, existing: TunnelRow | null, end: IpsecEndKey, configured: boolean, user: string | undefined): Promise<number | null> {
  // Review changes runs the route without applying anything: nothing to record.
  if (previewContext()) return existing?.id ?? null;
  const { psk: _psk, ...config } = input;
  if (existing) {
    await query(
      `UPDATE ipsec_tunnels SET config = $2::jsonb, configured = configured || jsonb_build_object($3::text, $4::boolean), updated_at = NOW() WHERE id = $1`,
      [existing.id, JSON.stringify(config), end, configured]);
    return existing.id;
  }
  const row = await queryOne<{ id: number }>(
    `INSERT INTO ipsec_tunnels (name, mode, a_device_id, b_device_id, config, configured, created_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, jsonb_build_object($6::text, $7::boolean), $8)
     ON CONFLICT (name) DO UPDATE SET config = EXCLUDED.config,
       configured = ipsec_tunnels.configured || EXCLUDED.configured, updated_at = NOW()
     RETURNING id`,
    [input.name, input.mode, input.a.deviceId, input.b.deviceId, JSON.stringify(config), end, configured, user ?? null]);
  return row!.id;
}

/**
 * The tunnel comes up only once both ends have their half, after the poll
 * that followed the change: read both ends' tunnels again a little later, so
 * the page shows it up without waiting for the slow poll.
 */
function refreshSoon(deviceIds: (number | null)[]): void {
  if (previewContext()) return;
  setTimeout(() => {
    for (const id of deviceIds) {
      if (id === null) continue;
      void (async () => {
        const d = await device(id);
        if (!d) return;
        const c = new DeviceCollector(d);
        try { await c.connect(); await c.collectTunnels(); } catch { /* the next slow poll catches up */ } finally { c.disconnect(); }
      })().catch(() => undefined);
    }
  }, 15_000).unref();
}

function endFor(input: IpsecTunnelInput, deviceId: number | null): IpsecEndKey | null {
  return ENDS.find((e) => input[e].deviceId !== null && input[e].deviceId === deviceId) ?? null;
}

// POST /api/ipsec-tunnels/apply?deviceId= { ...tunnel, id? } — set up the
// end on that device. Under Change Guard, and previewable.
router.post('/apply', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const parsed = await parseRequest(req, res); if (!parsed) return;
  const { input, existing } = parsed;
  const end = endFor(input, deviceId);
  if (!end) return res.status(400).json({ error: 'That device isn\'t an end of this tunnel.' });
  const d = (await device(deviceId))!;
  let plan: IpsecEndPlan;
  try {
    plan = planIpsecEnd(input.name, input, end, await readEnd(d, input, end));
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  }
  if (plan.problems.length) return res.status(400).json({ error: plan.problems.join(' '), problems: plan.problems });
  if (!plan.steps.length) {
    const id = await saveEnd(input, existing, end, true, req.user?.username);
    return res.json({ id, message: `${d.name} is already set up for ${input.name}.`, warnings: plan.warnings });
  }
  await withGuardedChange(deviceId, req, res,
    { kind: 'ipsec.tunnel', summary: `IPsec tunnel ${input.name}: ${input.a.name} to ${input.b.name} (${input.mode === 'route' ? 'route-based' : 'policy-based'})` },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeIpsec(s.command, s.params));
      refreshSoon([input.a.deviceId, input.b.deviceId]);
      return { id: existing?.id ?? null, message: `${d.name} is set up for ${input.name}.`, warnings: plan.warnings, steps: plan.steps.map((s) => s.description) };
    },
    async (c) => { await c.collectTunnels().catch(() => undefined); },
    {
      // Recorded once the outcome is known: not while the device is
      // putting its old setup back; an uncertain one is, in case it stands.
      commit: async ({ reverting }) => (reverting ? undefined : { id: await saveEnd(input, existing, end, true, req.user?.username) }),
    });
});

/**
 * Record that a tunnel's end is off its device, and forget the tunnel once no
 * managed end has it. True when the tunnel is forgotten.
 */
async function markEndGone(id: number, end: IpsecEndKey): Promise<boolean> {
  await query(`UPDATE ipsec_tunnels SET configured = configured || jsonb_build_object($2::text, false), updated_at = NOW() WHERE id = $1`, [id, end]);
  const left = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM ipsec_tunnels t, jsonb_each(t.configured) c
      WHERE t.id = $1 AND c.value = 'true'::jsonb
        AND ((c.key = 'a' AND t.a_device_id IS NOT NULL) OR (c.key = 'b' AND t.b_device_id IS NOT NULL))`, [id]);
  if (!left?.n) await query(`DELETE FROM ipsec_tunnels WHERE id = $1`, [id]);
  return !left?.n;
}

// POST /api/ipsec-tunnels/:id/remove?deviceId= — take the tunnel off that
// device: everything it made there. The row goes once no managed end has it.
router.post('/:id/remove', requireWrite, async (req, res) => {
  const t = await tunnel(strictId(req.params.id) ?? 0);
  if (!t) return res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' });
  const deviceId = strictId(req.query.deviceId);
  const end = ENDS.find((e) => deviceId !== null && t[`${e}_device_id`] === deviceId);
  if (!deviceId || !end) return res.status(400).json({ error: 'That device isn\'t an end of this tunnel.' });
  const d = (await device(deviceId))!;
  let plan: IpsecEndPlan;
  try {
    const c = new DeviceCollector(d);
    try {
      await c.connect();
      plan = planIpsecEnd(t.name, null, end, await c.readIpsec(t.name, t.config[end].subnets));
    } finally {
      c.disconnect();
    }
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  }
  const finish = async () => (previewContext() ? false : markEndGone(t.id, end));
  if (!plan.steps.length) {
    const gone = await finish();
    return res.json({ message: `${d.name} has nothing of ${t.name} left.`, removed: gone });
  }
  await withGuardedChange(deviceId, req, res,
    { kind: 'ipsec.tunnel', summary: `Remove IPsec tunnel ${t.name} from ${d.name}` },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeIpsec(s.command, s.params));
      refreshSoon([t.a_device_id, t.b_device_id]);
      return { message: `${t.name} is removed from ${d.name}.`, removed: false, steps: plan.steps.map((s) => s.description) };
    },
    async (c) => { await c.collectTunnels().catch(() => undefined); },
    {
      // Marked removed only once the removal stands.
      commit: async ({ stands }) => (stands
        ? { removed: await finish() }
        : { warnings: [`MikroMan keeps ${t.name} as set up on ${d.name} until the removal is confirmed: remove it again once ${d.name} has settled.`] }),
    });
});

// POST /api/ipsec-tunnels/:id/forget-end?deviceId= — stop tracking the
// tunnel on a device that can't be reached to remove it (#652). The device
// isn't touched: whatever the tunnel added there stays until removed by hand.
router.post('/:id/forget-end', requireWrite, async (req, res) => {
  const t = await tunnel(strictId(req.params.id) ?? 0);
  if (!t) return res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' });
  const deviceId = strictId(req.query.deviceId);
  const end = ENDS.find((e) => deviceId !== null && t[`${e}_device_id`] === deviceId);
  if (!deviceId || !end) return res.status(400).json({ error: 'That device isn\'t an end of this tunnel.' });
  const gone = await markEndGone(t.id, end);
  const name = t.config[end].name;
  console.log(`[ipsec] ${logSafe(req.user?.username ?? '?')} forgot ${logSafe(t.name)} on ${logSafe(name)} without removing it from the device`);
  return res.json({
    message: gone
      ? `${t.name} is forgotten. Its IPsec items, routes and firewall rules stay on ${name} until you remove them there.`
      : `${t.name} is no longer tracked on ${name}. What it added there stays until you remove it there.`,
    removed: gone,
  });
});

// DELETE /api/ipsec-tunnels/:id — forget a tunnel whose managed ends are
// gone from MTM or already cleared; the devices aren't touched.
router.delete('/:id', requireWrite, async (req, res) => {
  const t = await tunnel(strictId(req.params.id) ?? 0);
  if (!t) return res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' });
  const ids = managedIds(t);
  if (ids.length && (await devicesDenied(req.user!, ids, 'operator')).length) return res.status(404).json({ error: 'Device not found' });
  const still = ENDS.filter((e) => t[`${e}_device_id`] !== null && t.configured[e]);
  if (still.length) {
    return res.status(409).json({ error: `Remove the tunnel from ${still.map((e) => t.config[e].name).join(' and ')} first, or it stays on ${still.length === 1 ? 'that device' : 'those devices'}.` });
  }
  await query(`DELETE FROM ipsec_tunnels WHERE id = $1`, [t.id]);
  return res.json({ message: `${t.name} is forgotten.` });
});

export default router;
