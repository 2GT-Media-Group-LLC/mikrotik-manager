/**
 * ZeroTier setup (#465). The form checks each router (package, device mode,
 * space), installs the package where it can (a reboot), plans every router's
 * part, and applies one router at a time under Change Guard: the controller
 * first when one of the routers hosts the network, since the network ID is
 * made there. The table keeps the network and its routers.
 */
import { Router, type Request, type Response } from 'express';
import { siteList } from '../utils/siteScope';
import { activeSite } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, devicesDenied, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps, afterWrites, type WriteState } from '../services/changeGuard/partialApply';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { previewContext } from '../utils/previewContext';
import { cidrText, parseCidr } from '../utils/ipv4Renumber';
import { isNewerRosVersion } from '../utils/rosVersion';
import {
  parseZtNetwork, planZtController, planZtMember, ztAddress, ztInterface, ztNameTaken, ztReadiness, ZT_INSTANCE,
  type ZtLive, type ZtMember, type ZtMode, type ZtNetworkInput, type ZtStep,
} from '../utils/zerotierSetup';

const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface NetRow {
  id: number; name: string; mode: ZtMode; network_id: string | null; controller_device_id: number | null;
  config: { subnet: string; openFirewall: boolean; members: ZtMember[] };
  configured: Record<string, boolean>;
  created_by: string | null; created_at: string; updated_at: string;
}

const errText = (err: unknown) => (err as Error)?.message ?? String(err);
const device = (id: number) => queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
const network = (id: number) => queryOne<NetRow>(`SELECT * FROM zerotier_networks WHERE id = $1`, [id]);

async function withDevice<T>(d: DeviceRow, fn: (c: DeviceCollector) => Promise<T>): Promise<T> {
  const c = new DeviceCollector(d);
  try { await c.connect(); return await fn(c); } finally { c.disconnect(); }
}

/** A device's ZeroTier state; without the package in the list, ask MikroTik's servers for it first. */
async function readLive(c: DeviceCollector): Promise<ZtLive> {
  let live = await c.readZerotier();
  if (!live.packages.some((p) => p.name === 'zerotier')) {
    await c.checkForUpdates().catch(() => undefined);
    live = await c.readZerotier();
  }
  return live;
}

/** The request as a network: the stored one's name, mode and member addresses kept when editing. */
async function parseRequest(req: Request, res: Response): Promise<{ input: ZtNetworkInput; existing: NetRow | null; devices: Map<number, DeviceRow> } | null> {
  const id = req.body?.id === undefined || req.body?.id === null ? null : strictId(req.body.id);
  if (req.body?.id !== undefined && req.body?.id !== null && id === null) { res.status(400).json({ error: 'Malformed network id' }); return null; }
  const existing = id === null ? null : await network(id);
  if (id !== null && !existing) { res.status(404).json({ error: 'That network is no longer in MikroMan.' }); return null; }
  // Changing a network changes it for every router in it, not only the ones
  // sent along: without this, an operator of one site could rewrite a network
  // that is mostly another's.
  if (existing) {
    const stored = (await query<{ id: number }>(`SELECT id FROM devices WHERE id = ANY($1::int[])`,
      [[...existing.config.members.map((m) => m.deviceId), ...(existing.controller_device_id ? [existing.controller_device_id] : [])]])).map((d) => d.id);
    if ((await devicesDenied(req.user!, stored, 'operator')).length) {
      res.status(403).json({ error: 'This network also has routers you can\'t change, so it can only be edited by someone who manages all of them.' }); return null;
    }
  }
  const parsed = parseZtNetwork(req.body, existing ? { name: existing.name, mode: existing.mode, network_id: existing.network_id, members: existing.config.members } : null);
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return null; }
  const { input } = parsed;
  if (existing && existing.mode === 'hosted' && existing.controller_device_id !== null && existing.controller_device_id !== input.controllerId) {
    res.status(400).json({ error: 'A network keeps the router that hosts it. Remove it and set up a new one to move it.' }); return null;
  }
  if (!existing && await queryOne(`SELECT id FROM zerotier_networks WHERE name = $1`, [input.name])) {
    res.status(409).json({ error: `A ZeroTier network named ${input.name} already exists. Choose another name, or edit that one.` }); return null;
  }
  const ids = input.members.map((m) => m.deviceId);
  if ((await devicesDenied(req.user!, ids, 'operator')).length) { res.status(404).json({ error: 'Device not found' }); return null; }
  const devices = new Map<number, DeviceRow>();
  for (const m of input.members) {
    const d = await device(m.deviceId);
    if (!d) { res.status(404).json({ error: 'Device not found' }); return null; }
    devices.set(m.deviceId, d);
    m.name = d.name;
  }
  return { input, existing, devices };
}

/** The routers taken out of the network since it was saved, with their ZeroTier addresses where known. */
function removedMembers(existing: NetRow | null, input: ZtNetworkInput): ZtMember[] {
  return (existing?.config.members ?? []).filter((m) => !input.members.some((x) => x.deviceId === m.deviceId));
}

async function ztAddressOf(deviceId: number): Promise<string | null> {
  const d = await device(deviceId);
  if (!d) return null;
  try { return await withDevice(d, async (c) => ztAddress((await c.readZerotier()).instances?.find((i) => i.name === ZT_INSTANCE))); } catch { return null; }
}

// GET /api/zerotier — the networks set up here that the account can see, each router's state from the slow poll.
router.get('/', async (req, res) => {
  const rows = await query<NetRow>(`SELECT * FROM zerotier_networks ORDER BY name`);
  // With a site chosen, only the networks with a member in it (#605).
  const sites = siteList(activeSite(req));
  const inSite = sites ? new Set((await query<{ id: number }>(
    `SELECT id FROM devices WHERE site_id = ANY($1::int[])`, [sites])).map((d) => Number(d.id))) : null;
  const visible: NetRow[] = [];
  for (const r of rows) {
    const ids = r.config.members.map((m) => m.deviceId);
    if (inSite && ids.length > 0 && !ids.some((id) => inSite.has(Number(id)))) continue;
    if (ids.length === 0 || (await devicesDenied(req.user!, ids, 'viewer')).length < ids.length) visible.push(r);
  }
  const keys = [...new Set(visible.map((r) => `zerotier:${ztInterface(r.name)}`))];
  const state = keys.length ? await query<{ device_id: number; tunnel_key: string; status: string; state: string; updated_at: string }>(
    `SELECT device_id, tunnel_key, status, state, updated_at FROM device_tunnels WHERE kind = 'zerotier' AND tunnel_key = ANY($1::text[])`, [keys]) : [];
  const names = new Map((await query<{ id: number; name: string }>(`SELECT id, name FROM devices`)).map((d) => [d.id, d.name]));
  return res.json(visible.map((r) => ({
    id: r.id, name: r.name, mode: r.mode, network_id: r.network_id, controller_device_id: r.controller_device_id,
    subnet: r.config.subnet, open_firewall: r.config.openFirewall, created_by: r.created_by, updated_at: r.updated_at,
    members: r.config.members.map((m) => ({
      ...m, name: names.get(m.deviceId) ?? `${m.name} (deleted)`, deleted: !names.has(m.deviceId),
      configured: !!r.configured[String(m.deviceId)],
      state: state.find((s) => s.device_id === m.deviceId && s.tunnel_key === `zerotier:${ztInterface(r.name)}`) ?? null,
    })),
  })));
});

// GET /api/zerotier/device?deviceId= — can this router run ZeroTier, and what it has now.
router.get('/device', async (req, res) => {
  const id = strictId(req.query.deviceId);
  if (!id) return res.status(400).json({ error: 'deviceId query param is required' });
  const d = await device(id);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  try {
    return res.json(await withDevice(d, async (c) => {
      const live = await readLive(c);
      const r = ztReadiness(live);
      const inst = live.instances?.find((i) => i.name === ZT_INSTANCE);
      const yes = (v?: string) => v === 'true' || v === 'yes';
      // Its LANs, to offer to the other routers: addresses that aren't the internet side or ZeroTier.
      const lans = [...new Set((await c.getIpAddresses())
        .filter((a) => !yes(a.disabled) && !yes(a.dynamic) && a.address && !a.address.endsWith('/32') && !String(a.interface).startsWith('zt')
          && !String(a.comment ?? '').startsWith('mtm '))
        .map((a) => cidrText(parseCidr(a.address)!)))];
      return {
        device_id: d.id, name: d.name, state: r.state, problems: r.problems,
        package_size: r.package?.size ?? null,
        architecture: live.resource['architecture-name'] ?? null,
        zt_address: ztAddress(inst), instance_online: !!inst && !yes(inst.disabled) && (yes(inst.online) || inst.state === 'running'),
        interfaces: (live.interfaces ?? []).map((i) => ({ name: i.name, network: i.network, network_name: i['network-name'] ?? null, status: i.status ?? null })),
        controllers: (live.controllers ?? []).map((n) => ({ name: n.name, network: n.network })),
        lans,
      };
    }));
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  }
});

// POST /api/zerotier/package?deviceId= { confirm: true, allow_upgrade? } — install the package. The router reboots.
router.post('/package', requireWrite, async (req, res) => {
  const id = strictId(req.query.deviceId);
  if (!id) return res.status(400).json({ error: 'deviceId query param is required' });
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Installing the package reboots the router. Repeat with {"confirm": true}.' });
  const d = await device(id);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  try {
    return await withDevice(d, async (c) => {
      const live = await readLive(c);
      const r = ztReadiness(live);
      if (r.state === 'ready') return res.status(409).json({ error: 'The zerotier package is already installed.' });
      if (r.state === 'blocked' || !r.package) return res.status(409).json({ error: r.problems.join(' ') });
      // RouterOS may install a newer release with the package: only with the user's say-so.
      const upd = await c.getUpdateVersions().catch(() => null);
      const installedV = (upd?.['installed-version'] ?? '').trim();
      const latestV = (upd?.['latest-version'] ?? '').trim();
      if (installedV && latestV && isNewerRosVersion(latestV, installedV) && req.body?.allow_upgrade !== true) {
        return res.status(409).json({
          error: `RouterOS ${latestV} is available for ${d.name}, which runs ${installedV}, and RouterOS may install it along with the package. Allow the upgrade, or upgrade it from the Firmware page first.`,
          upgrade_to: latestV,
        });
      }
      await c.changePackage(r.package.id, true);
      return res.json({ started: true, message: `Installing the zerotier package. ${d.name} reboots now; check it again once it's back.` });
    });
  } catch (err) {
    return res.status(502).json({ error: `Couldn't install it on ${d.name}: ${errText(err)}` });
  }
});

interface PlanEnd { device_id: number; name: string; role: 'controller' | 'member'; readiness: string; problems: string[]; steps: string[]; warnings: string[]; zt_address: string | null }

// POST /api/zerotier/plan — what each router gets, in order (the controller first). Reads only.
router.post('/plan', requireWrite, async (req, res) => {
  const parsed = await parseRequest(req, res); if (!parsed) return;
  const { input, existing, devices } = parsed;
  const order = input.mode === 'hosted' ? [input.controllerId!, ...input.members.map((m) => m.deviceId).filter((x) => x !== input.controllerId)] : input.members.map((m) => m.deviceId);
  const lives = new Map<number, ZtLive>();
  const out: PlanEnd[] = [];
  for (const id of order) {
    const d = devices.get(id)!;
    const role = id === input.controllerId ? 'controller' : 'member';
    try {
      const live = await withDevice(d, readLive);
      lives.set(id, live);
      const r = ztReadiness(live);
      const addr = ztAddress(live.instances?.find((i) => i.name === ZT_INSTANCE));
      const steps: ZtStep[] = []; const warnings: string[] = [];
      const net = input.networkId ?? '(made by the router that hosts it)';
      const member = planZtMember(input.name, { ...input, networkId: net }, live);
      steps.push(...member.steps); warnings.push(...member.warnings);
      const taken = ztNameTaken(input.name, live, { controller: role === 'controller', known: !!existing?.configured[String(id)] });
      out.push({ device_id: id, name: d.name, role, readiness: taken ? 'blocked' : r.state, problems: [...(r.state === 'install' ? [] : r.problems), ...(taken ? [taken] : [])], steps: steps.map((s) => s.description), warnings, zt_address: addr });
    } catch (err) {
      out.push({ device_id: id, name: d.name, role, readiness: 'blocked', problems: [`Couldn't read ${d.name}: ${errText(err)}`], steps: [], warnings: [], zt_address: null });
    }
  }
  if (input.mode === 'hosted') {
    const ctrl = out[0];
    const live = lives.get(input.controllerId!);
    if (live) {
      const addrs = Object.fromEntries(out.map((o) => [o.device_id, o.zt_address]));
      const removed = removedMembers(existing, input).map((m) => m.zt).filter((x): x is string => !!x);
      const p = planZtController(input.name, input, live, addrs, removed);
      ctrl.steps.push(...p.steps.map((s) => s.description));
      ctrl.warnings.push(...p.warnings.filter((w) => !/no ZeroTier address yet/.test(w)));
    }
  }
  const leaving = removedMembers(existing, input).map((m) => m.name);
  return res.json({
    name: input.name, mode: input.mode, ends: out,
    warnings: [
      ...(leaving.length ? [`${leaving.join(', ')} ${leaving.length === 1 ? 'leaves' : 'leave'} the network: remove ${leaving.length === 1 ? 'it' : 'them'} with Remove on the network's row.`] : []),
      ...(input.mode === 'central' ? ['Authorize each router in ZeroTier Central by its ZeroTier address once it has joined.'] : []),
    ],
  });
});

async function saveNetwork(input: ZtNetworkInput, existing: NetRow | null, patch: { networkId?: string | null; configuredId?: number; configured?: boolean; ztAddrs?: Record<number, string | null> }, user?: string): Promise<number | null> {
  if (previewContext()) return existing?.id ?? null;
  const members = input.members.map((m) => {
    const before = existing?.config.members.find((x) => x.deviceId === m.deviceId);
    return { ...m, zt: patch.ztAddrs?.[m.deviceId] ?? before?.zt ?? null };
  });
  // Routers taken out stay listed until they're removed from the network.
  const leaving = removedMembers(existing, input).filter((m) => existing?.configured[String(m.deviceId)]);
  const config = { subnet: input.subnet, openFirewall: input.openFirewall, members: [...members, ...leaving] };
  const networkId = patch.networkId ?? input.networkId;
  const conf = patch.configuredId !== undefined ? { [String(patch.configuredId)]: patch.configured ?? true } : {};
  if (existing) {
    await query(`UPDATE zerotier_networks SET config = $2::jsonb, network_id = COALESCE($3, network_id), configured = configured || $4::jsonb, updated_at = NOW() WHERE id = $1`,
      [existing.id, JSON.stringify(config), networkId, JSON.stringify(conf)]);
    return existing.id;
  }
  const row = await queryOne<{ id: number }>(
    `INSERT INTO zerotier_networks (name, mode, network_id, controller_device_id, config, configured, created_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
     ON CONFLICT (name) DO UPDATE SET config = EXCLUDED.config, network_id = COALESCE(EXCLUDED.network_id, zerotier_networks.network_id),
       configured = zerotier_networks.configured || EXCLUDED.configured, updated_at = NOW()
     RETURNING id`,
    [input.name, input.mode, networkId, input.controllerId, JSON.stringify(config), JSON.stringify(conf), user ?? null]);
  return row!.id;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A read after the writes: a busy router can be slow to answer, and the writes have landed. */
async function retryRead<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (err) { if (i >= tries) throw err; await sleep(3000); }
  }
}

/** The instance online: it reaches ZeroTier's root servers. Needed before a network can be made. */
async function waitOnline(c: DeviceCollector, seconds: number): Promise<ZtLive> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const live = await retryRead(() => c.readZerotier());
    const inst = live.instances?.find((i) => i.name === ZT_INSTANCE);
    if (inst && (inst.online === 'true' || inst.state === 'running') && ztAddress(inst)) return live;
    if (Date.now() > until) {
      throw new Error(`The ZeroTier instance didn't come online within ${seconds} s: the router must reach ZeroTier's root servers (outgoing UDP 9993 and the internet).`);
    }
    await sleep(2000);
  }
}

// POST /api/zerotier/apply?deviceId= { ...network, id? } — set up one router's part. Under Change Guard, and previewable.
router.post('/apply', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const parsed = await parseRequest(req, res); if (!parsed) return;
  const { input, existing, devices } = parsed;
  const d = devices.get(deviceId);
  if (!d) return res.status(400).json({ error: 'That router isn\'t in this network.' });
  const isController = input.mode === 'hosted' && deviceId === input.controllerId;
  if (input.mode === 'hosted' && !isController && !input.networkId) {
    return res.status(409).json({ error: `Set up ${devices.get(input.controllerId!)!.name} first: it makes the network.` });
  }
  let live: ZtLive;
  try { live = await withDevice(d, readLive); } catch (err) { return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` }); }
  const r = ztReadiness(live);
  if (r.state !== 'ready') return res.status(409).json({ error: r.state === 'install' ? `Install the zerotier package on ${d.name} first.` : r.problems.join(' ') });

  const taken = ztNameTaken(input.name, live, { controller: isController, known: !!existing?.configured[String(deviceId)] });
  if (taken) return res.status(409).json({ error: `${d.name}: ${taken}` });

  let record: Parameters<typeof saveNetwork>[2] | null = null;
  await withGuardedChange(deviceId, req, res,
    { kind: 'zerotier.network', summary: `ZeroTier ${input.name}: ${isController ? 'host the network' : 'join'} on ${d.name}`, timeoutSec: 180 },
    async (c) => {
      // Partial once anything was written; recorded once the guard's
      // outcome is known, from what this run found.
      const state: WriteState = { wrote: false };
      try {
        const done: string[] = [];
        const run = (steps: ZtStep[]) => applySteps(steps, async (s) => { await c.writeZerotier(s.command, s.params); done.push(s.description); }, state);
        let networkId = input.networkId;
        const ztAddrs: Record<number, string | null> = {};
        const notes: string[] = [];
        if (isController) {
          // The instance on, and online, before the network can get its ID.
          await run(planZtMember(input.name, { ...input, networkId: null }, live).steps.filter((s) => s.command === '/zerotier/set'));
          const now = previewContext() ? live : await waitOnline(c, 60);
          for (const m of input.members) ztAddrs[m.deviceId] = m.deviceId === deviceId ? ztAddress(now.instances?.find((i) => i.name === ZT_INSTANCE)) : await ztAddressOf(m.deviceId);
          const removed = removedMembers(existing, input).map((m) => m.zt).filter((x): x is string => !!x);
          await run(planZtController(input.name, input, now, ztAddrs, removed).steps);
          if (!previewContext()) {
            const after = await retryRead(() => c.readZerotier());
            networkId = after.controllers?.find((n) => n.name === input.name)?.network ?? null;
            if (!networkId) {
              // Made, but no ID yet: record it, and the next run carries on from here.
              record = { configuredId: deviceId, configured: true, ztAddrs };
              return { id: existing?.id ?? null, network_id: null, message: `${d.name} made the network ${input.name}, but RouterOS shows no network ID yet. Set it up again in a moment to finish.`, warnings: notes, steps: done };
            }
            live = after;
          } else {
            networkId = networkId ?? '(new network ID)';
          }
          for (const m of input.members) if (!ztAddrs[m.deviceId]) notes.push(`${m.name} isn't admitted yet (no ZeroTier address: install the package there); it is when it's set up.`);
        }
        await run(planZtMember(input.name, { ...input, networkId }, live).steps);
        if (input.mode === 'hosted' && !isController && !previewContext()) {
          // Admit this router on the controller now that it has an address.
          const mine = await waitOnline(c, 60).then((l) => ztAddress(l.instances?.find((i) => i.name === ZT_INSTANCE))).catch(() => ztAddress(live.instances?.find((i) => i.name === ZT_INSTANCE)));
          ztAddrs[deviceId] = mine;
          const ctrl = await device(input.controllerId!);
          if (ctrl && mine) {
            try {
              await withDevice(ctrl, async (cc) => {
                const cl = await cc.readZerotier();
                const known = Object.fromEntries(input.members.map((m) => [m.deviceId, m.deviceId === deviceId ? mine : existing?.config.members.find((x) => x.deviceId === m.deviceId)?.zt ?? null]));
                // Only this router's entry: the rest is the controller's own setup.
                const admit = planZtController(input.name, input, cl, known).steps
                  .filter((s) => (s.command === '/zerotier/controller/member/add' || s.command === '/zerotier/controller/member/set') && s.description.includes(`(${mine})`));
                for (const s of admit) { await cc.writeZerotier(s.command, s.params); done.push(`${ctrl.name}: ${s.description}`); }
              });
            } catch (err) {
              notes.push(`${d.name} joined, but ${ctrl.name} couldn't admit it: ${errText(err)}. Set it up again to retry.`);
            }
          }
        }
        if (input.mode === 'central') {
          const addr = ztAddress((await retryRead(() => c.readZerotier()).catch(() => live)).instances?.find((i) => i.name === ZT_INSTANCE));
          ztAddrs[deviceId] = addr;
          if (addr) notes.push(`Authorize ${d.name} in ZeroTier Central: its ZeroTier address is ${addr}.`);
        }
        record = { networkId, configuredId: deviceId, configured: true, ztAddrs };
        return {
          id: existing?.id ?? null, network_id: networkId,
          message: done.length ? `${d.name} is set up for ${input.name}.` : `${d.name} is already set up for ${input.name}.`,
          warnings: notes, steps: done,
        };
      } catch (err) {
        throw afterWrites(err, state);
      }
    },
    async (c) => { await c.collectTunnels().catch(() => undefined); },
    {
      commit: async ({ reverting }) => (reverting || !record ? undefined : { id: await saveNetwork(input, existing, record, req.user?.username) }),
    });
});

// POST /api/zerotier/:id/remove?deviceId= — take one router out. On the router
// that hosts the network, the network itself goes, for every router in it.
router.post('/:id/remove', requireWrite, async (req, res) => {
  const net = await network(strictId(req.params.id) ?? 0);
  if (!net) return res.status(404).json({ error: 'That network is no longer in MikroMan.' });
  const deviceId = strictId(req.query.deviceId);
  const member = net.config.members.find((m) => m.deviceId === deviceId);
  if (!deviceId || !member) return res.status(400).json({ error: 'That router isn\'t in this network.' });
  const d = await device(deviceId);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  const isController = net.mode === 'hosted' && net.controller_device_id === deviceId;
  let live: ZtLive;
  try { live = await withDevice(d, (c) => c.readZerotier()); } catch (err) { return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` }); }
  const notOurs = ztNameTaken(net.name, live, { controller: isController, known: !!net.configured[String(deviceId)] });
  const steps = notOurs ? [] : [
    ...planZtMember(net.name, null, live).steps,
    ...(isController ? planZtController(net.name, null, live, {}).steps : []),
  ];
  const finish = async () => {
    if (previewContext()) return false;
    const members = net.config.members.filter((m) => m.deviceId !== deviceId);
    const configured = { ...net.configured }; delete configured[String(deviceId)];
    if (isController || !Object.values(configured).some(Boolean)) {
      if (isController && members.some((m) => configured[String(m.deviceId)])) {
        // The network is gone; the others keep an interface that can't join until they're removed too.
        await query(`UPDATE zerotier_networks SET config = $2::jsonb, configured = $3::jsonb, controller_device_id = NULL, updated_at = NOW() WHERE id = $1`,
          [net.id, JSON.stringify({ ...net.config, members }), JSON.stringify(configured)]);
        return false;
      }
      await query(`DELETE FROM zerotier_networks WHERE id = $1`, [net.id]);
      return true;
    }
    await query(`UPDATE zerotier_networks SET config = $2::jsonb, configured = $3::jsonb, updated_at = NOW() WHERE id = $1`,
      [net.id, JSON.stringify({ ...net.config, members }), JSON.stringify(configured)]);
    return false;
  };
  const deauthorize = async (): Promise<string | null> => {
    if (isController || net.mode !== 'hosted' || !net.controller_device_id || !member.zt || previewContext()) return null;
    const ctrl = await device(net.controller_device_id);
    if (!ctrl) return null;
    try {
      await withDevice(ctrl, async (cc) => {
        const cl = await cc.readZerotier();
        const entry = cl.members?.find((m) => m.network === net.name && m['zt-address'] === member.zt);
        if (entry) await cc.writeZerotier('/zerotier/controller/member/remove', { '.id': entry['.id'] });
      });
      return null;
    } catch (err) {
      return `${ctrl.name} still lists ${d.name} as a member: ${errText(err)}.`;
    }
  };
  if (!steps.length) {
    const note = await deauthorize();
    const gone = await finish();
    return res.json({ message: `${d.name} has nothing of ${net.name} left.`, removed: gone, warnings: note ? [note] : [] });
  }
  await withGuardedChange(deviceId, req, res,
    { kind: 'zerotier.network', summary: `Remove ZeroTier ${net.name} from ${d.name}` },
    async (c) => {
      await applySteps(steps, (s) => c.writeZerotier(s.command, s.params));
      return { message: `${net.name} is removed from ${d.name}.`, removed: false, warnings: [] as string[], steps: steps.map((s) => s.description) };
    },
    async (c) => { await c.collectTunnels().catch(() => undefined); },
    {
      // Taken off the controller and out of MikroMan's record only once the
      // removal stands: the router may still put itself back in the network.
      commit: async ({ stands }) => {
        if (!stands) return { warnings: [`MikroMan keeps ${d.name} in ${net.name} until the removal is confirmed: remove it again once ${d.name} has settled.`] };
        const note = await deauthorize();
        return { removed: await finish(), warnings: note ? [note] : [] };
      },
    });
});

// DELETE /api/zerotier/:id — forget a network no router has any more; the routers aren't touched.
router.delete('/:id', requireWrite, async (req, res) => {
  const net = await network(strictId(req.params.id) ?? 0);
  if (!net) return res.status(404).json({ error: 'That network is no longer in MikroMan.' });
  const ids = net.config.members.map((m) => m.deviceId);
  if (ids.length && (await devicesDenied(req.user!, ids, 'operator')).length) return res.status(404).json({ error: 'Device not found' });
  const still = net.config.members.filter((m) => net.configured[String(m.deviceId)]);
  const existing = await query<{ id: number }>(`SELECT id FROM devices WHERE id = ANY($1::int[])`, [still.map((m) => m.deviceId)]);
  if (existing.length) return res.status(409).json({ error: `Remove it from ${still.filter((m) => existing.some((e) => e.id === m.deviceId)).map((m) => m.name).join(', ')} first.` });
  await query(`DELETE FROM zerotier_networks WHERE id = $1`, [net.id]);
  return res.json({ message: `${net.name} is forgotten.` });
});

// GET /api/zerotier/:id/members — the hosting router's member list, live: who is authorized and last seen.
router.get('/:id/members', async (req, res) => {
  const net = await network(strictId(req.params.id) ?? 0);
  if (!net) return res.status(404).json({ error: 'That network is no longer in MikroMan.' });
  if (net.mode !== 'hosted' || !net.controller_device_id) return res.json({ members: [] });
  if ((await devicesDenied(req.user!, [net.controller_device_id], 'viewer')).length) return res.status(404).json({ error: 'Device not found' });
  const ctrl = await device(net.controller_device_id);
  if (!ctrl) return res.json({ members: [] });
  try {
    const live = await withDevice(ctrl, (c) => c.readZerotier());
    return res.json({
      members: (live.members ?? []).filter((m) => m.network === net.name).map((m) => ({
        name: m.name || null, zt_address: m['zt-address'], ip_address: m['ip-address'] || null,
        authorized: m.authorized === 'true', last_seen: m['last-seen'] || null, lost: m.lost === 'true',
      })),
    });
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${ctrl.name}: ${errText(err)}` });
  }
});

export default router;
