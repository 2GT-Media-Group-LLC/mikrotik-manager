import { Router, Request, Response } from 'express';
import { deviceSiteAccess, deviceIdQuery } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps, afterWrites, type WriteState } from '../services/changeGuard/partialApply';
import { randomBytes } from 'crypto';
import { queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { maskSecretsForReadOnly } from '../utils/redactSecrets';
import { DeviceCollector, DeviceRow } from '../services/mikrotik/DeviceCollector';
import { readCapsman } from '../services/mikrotik/capsmanRead';
import { guestConfigName, guestFlavor, planCapsmanGuest, planCapsmanGuestRemoval } from '../utils/capsmanGuest';
import { ownItems } from '../utils/capsmanSetup';
import { planPortal, portalTheme, type PortalTheme } from '../utils/hotspotPortal';

const router = Router();
router.use(requireAuth);
// A site-scoped account only reaches devices in its own sites, with its role there (P1-7).
router.use(deviceSiteAccess(deviceIdQuery));
// Viewers and read-only tokens never receive device secrets (Wi-Fi keys,
// WireGuard private keys, SNMP communities, hotspot passwords).
router.use(maskSecretsForReadOnly);
// One write at a time per device, so a Change Guard revert can't undo another write.
router.use(deviceWriteLock(deviceIdFromQuery));

async function getDevice(id: number): Promise<DeviceRow | null> {
  return queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
}

/** ?deviceId= or body.deviceId, as a number; 0 when missing. */
function requestDeviceId(req: Request): number {
  return parseInt(String(req.query.deviceId ?? (req.body as { deviceId?: number })?.deviceId ?? ''), 10) || 0;
}

// Run fn against a connected collector for ?deviceId= / body.deviceId
async function withDevice<T>(
  req: Request, res: Response,
  fn: (c: DeviceCollector) => Promise<T>
): Promise<T | undefined> {
  const deviceId = parseInt(String(req.query.deviceId ?? (req.body as { deviceId?: number })?.deviceId ?? ''), 10);
  if (!deviceId) { res.status(400).json({ error: 'deviceId is required' }); return undefined; }
  const device = await getDevice(deviceId);
  if (!device) { res.status(404).json({ error: 'Device not found' }); return undefined; }
  const collector = new DeviceCollector(device);
  try {
    await collector.connect();
    return await fn(collector);
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
    return undefined;
  } finally {
    collector.disconnect();
  }
}

// ─── Overview ────────────────────────────────────────────────────────────────

// GET /api/guest-wifi/overview?deviceId=
router.get('/overview', async (req, res) => {
  const result = await withDevice(req, res, async (c) => {
    const [servers, profiles, userProfiles, users, active, interfaces] = await Promise.all([
      c.getHotspotServers(), c.getHotspotProfiles(), c.getHotspotUserProfiles(),
      c.getHotspotUsers(), c.getHotspotActive(),
      c.getInterfacesLive().catch(() => [] as Record<string, string>[]),
    ]);
    // A CAPsMAN controller can serve the guest SSID to its APs (#517).
    const cm = await readCapsman(c).catch(() => null);
    const flavor = cm ? guestFlavor(cm.live) : null;
    const live = flavor ? cm!.live[flavor]! : null;
    return {
      servers, profiles, userProfiles,
      portal: Object.fromEntries(profiles.map((p) => [p['name'], portalTheme(p)])),
      capsman: live ? {
        flavor,
        bridge: ownItems(live).configuration?.['datapath.bridge'] ?? cm!.bridges[0] ?? null,
        rules: live.provisioning.filter((r) => r.disabled !== 'true').length,
        guest_configs: live.configurations.filter((x) => (x.name ?? '').startsWith('mtm-guest-')).map((x) => x.name),
      } : null,
      userCount: users.length,
      activeCount: active.length,
      interfaces: interfaces
        .filter(i => /^(bridge|vlan|wifi|wlan|ether)/i.test(i['name'] || '') && i['disabled'] !== 'true')
        .map(i => ({ name: i['name'], type: i['type'] || '' })),
    };
  });
  if (result !== undefined) res.json(result);
});

// ─── Guided setup ─────────────────────────────────────────────────────────────

/**
 * The guest SSID served through CAPsMAN (#517): the controller hands it to
 * every AP that joins, and the hotspot runs here, on the guest bridge
 * (legacy, tunnelled) or the guest VLAN (wifi). Under Change Guard.
 */
async function setupThroughCapsman(req: Request, res: Response, deviceId: number, o: {
  name: string; gatewayCidr: string; poolRange: string; dnsName?: string; rateLimit?: string;
  ssid: string; passphrase: string; vlanId?: number; masquerade: boolean;
}): Promise<void> {
  const device = await getDevice(deviceId);
  if (!device) { res.status(404).json({ error: 'Device not found' }); return; }
  let cm: Awaited<ReturnType<typeof readCapsman>>;
  const reader = new DeviceCollector(device);
  try { await reader.connect(); cm = await readCapsman(reader); } catch (err) {
    res.status(502).json({ error: (err as Error).message }); return;
  } finally { reader.disconnect(); }
  const flavor = guestFlavor(cm.live);
  if (!flavor) { res.status(400).json({ error: `${device.name} isn't a CAPsMAN controller. Set up CAPsMAN on it first, or create the guest SSID on an access point's own radios.` }); return; }
  const live = cm.live[flavor]!;
  const apBridge = ownItems(live).configuration?.['datapath.bridge'] ?? cm.bridges[0] ?? '';
  const bridge = flavor === 'legacy' ? `${o.name}-br` : apBridge;
  const plan = planCapsmanGuest({ name: o.name, ssid: o.ssid, passphrase: o.passphrase, bridge, vlanId: o.vlanId }, live);
  if (plan.problems.length) { res.status(400).json({ error: plan.problems.join(' ') }); return; }
  await withGuardedChange(deviceId, req, res,
    { kind: 'hotspot.setup', summary: `Set up guest network '${o.name}' through CAPsMAN (${o.ssid})`, timeoutSec: 300 },
    async (c) => {
      // Partial once anything may have been written, so the restore point
      // stays armed for a setup that stopped half-way.
      const state: WriteState = { wrote: false };
      try {
        const target = await c.prepareCapsmanGuestTarget(o.name, { flavor, bridge: apBridge, vlanId: o.vlanId });
        state.wrote = true; // it may have made the guest bridge or VLAN
        await applySteps(plan.steps, (s) => c.writeCapsman(s.command, s.params), state);
        const result = await c.setupGuestNetwork({
          name: o.name, gatewayCidr: o.gatewayCidr, poolRange: o.poolRange, dnsName: o.dnsName, rateLimit: o.rateLimit,
          interfaceName: target.target, masquerade: o.masquerade,
        });
        return { ...result, capsman: { flavor, configuration: guestConfigName(o.name), steps: plan.steps.map((s) => s.description) }, warnings: [...target.warnings, ...plan.warnings, ...result.warnings] };
      } catch (err) {
        throw afterWrites(err, state);
      }
    });
}

// POST /api/guest-wifi/setup
router.post('/setup', requireWrite, async (req, res) => {
  const { name, interfaceName, gatewayCidr, poolRange, dnsName, rateLimit } = req.body as Record<string, string>;
  const { ssid, vlanId, masquerade, capsman } = req.body as {
    ssid?: { ssid?: string; passphrase?: string }; vlanId?: number; masquerade?: boolean; capsman?: boolean;
  };
  if (!name || !/^[a-z0-9-]{2,24}$/i.test(name)) { res.status(400).json({ error: 'name (2-24 alphanumeric/dash) is required' }); return; }
  if (!ssid?.ssid && !interfaceName) { res.status(400).json({ error: 'Provide a guest SSID to create, or an existing interfaceName' }); return; }
  if (ssid?.ssid && (ssid.ssid.length < 1 || ssid.ssid.length > 32)) { res.status(400).json({ error: 'SSID must be 1-32 characters' }); return; }
  if (ssid?.passphrase && ssid.passphrase.length < 8) { res.status(400).json({ error: 'Passphrase must be at least 8 characters (or empty for an open network)' }); return; }
  if (vlanId !== undefined && (!Number.isInteger(vlanId) || vlanId < 1 || vlanId > 4094)) { res.status(400).json({ error: 'vlanId must be 1-4094' }); return; }
  if (!/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(gatewayCidr || '')) { res.status(400).json({ error: 'gatewayCidr must look like 10.5.50.1/24' }); return; }
  if (!/^\d{1,3}(\.\d{1,3}){3}-\d{1,3}(\.\d{1,3}){3}$/.test(poolRange || '')) { res.status(400).json({ error: 'poolRange must look like 10.5.50.10-10.5.50.254' }); return; }
  if (rateLimit && !/^\d+[kMG]?\/\d+[kMG]?$/.test(rateLimit)) { res.status(400).json({ error: 'rateLimit must look like 10M/10M (rx/tx)' }); return; }

  const deviceId = requestDeviceId(req);
  if (!deviceId) { res.status(400).json({ error: 'deviceId is required' }); return; }
  if (capsman === true) {
    if (!ssid?.ssid) { res.status(400).json({ error: 'Enter the guest SSID the access points broadcast.' }); return; }
    await setupThroughCapsman(req, res, deviceId, {
      name: name.toLowerCase(), gatewayCidr, poolRange, dnsName, rateLimit,
      ssid: ssid.ssid, passphrase: ssid.passphrase ?? '', vlanId, masquerade: masquerade !== false,
    });
    return;
  }
  // Guarded (outside review P2-8): a hotspot on the interface the manager
  // arrives on puts it behind the hotspot's own firewall rules. Setup is several
  // steps, so the device gets longer before it would restore itself.
  await withGuardedChange(deviceId, req, res,
    {
      kind: 'hotspot.setup',
      summary: `Set up guest network '${name}'`,
      timeoutSec: 300,
      change: interfaceName ? { kind: 'path-object.change', name: interfaceName, what: 'Putting a hotspot on it' } : undefined,
    },
    (c) => c.setupGuestNetwork({
      name: name.toLowerCase(), gatewayCidr, poolRange, dnsName, rateLimit,
      interfaceName: interfaceName || undefined,
      ssid: ssid?.ssid ? { ssid: ssid.ssid, passphrase: ssid.passphrase || undefined } : undefined,
      vlanId, masquerade: masquerade !== false,
    }));
});

// ─── Vouchers (hotspot users) ─────────────────────────────────────────────────

// Human-friendly voucher codes: no ambiguous chars (0/O, 1/I/L)
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function generateCode(len = 8): string {
  const n = CODE_CHARS.length;
  // Rejection sampling: discard bytes at or above the largest multiple of n so
  // the modulo is uniform (avoids the slight bias of a raw byte % n).
  const limit = Math.floor(256 / n) * n;
  let out = '';
  while (out.length < len) {
    for (const b of randomBytes(len)) {
      if (b < limit) {
        out += CODE_CHARS[b % n];
        if (out.length === len) break;
      }
    }
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

// GET /api/guest-wifi/users?deviceId=
router.get('/users', async (req, res) => {
  const result = await withDevice(req, res, (c) => c.getHotspotUsers());
  if (result !== undefined) res.json(result);
});

// POST /api/guest-wifi/vouchers — batch-create voucher users
router.post('/vouchers', requireWrite, async (req, res) => {
  const { count, durationHours, dataCapMB, userProfile } = req.body as {
    count?: number; durationHours?: number; dataCapMB?: number; userProfile?: string;
  };
  const n = Math.min(Math.max(parseInt(String(count ?? 1), 10) || 1, 1), 100);

  // Fractional limits are honoured, not floored (outside review C7): 1.5 h is
  // 90 minutes and 0.5 MB is 512 KiB, where they used to become 1 h and 0.
  const limit = (v: unknown): number | null | 'bad' => {
    if (v === undefined || v === null || v === '' || v === 0) return null;
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? x : 'bad';
  };
  const hours = limit(durationHours);
  const megabytes = limit(dataCapMB);
  if (hours === 'bad' || megabytes === 'bad') {
    return res.status(400).json({ error: 'Duration and data cap must be positive numbers, or left empty for no limit.' });
  }
  const uptimeSec = hours === null ? null : Math.max(1, Math.round(hours * 3600));
  const capBytes = megabytes === null ? null : Math.max(1, Math.round(megabytes * 1024 * 1024));

  const result = await withDevice(req, res, async (c) => {
    const existing = new Set((await c.getHotspotUsers()).map(u => u['name']));
    const batch = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const codes: string[] = [];
    for (let i = 0; i < n; i++) {
      let code = generateCode();
      let guard = 0;
      while (existing.has(code) && guard++ < 20) code = generateCode();
      existing.add(code);
      const params: Record<string, string> = { name: code, comment: `voucher ${batch}` };
      if (userProfile) params['profile'] = userProfile;
      if (uptimeSec !== null) params['limit-uptime'] = `${uptimeSec}s`;
      if (capBytes !== null) params['limit-bytes-total'] = String(capBytes);
      await c.addHotspotUser(params);
      codes.push(code);
    }
    return { created: codes.length, codes };
  });
  if (result !== undefined) res.status(201).json(result);
});

// DELETE /api/guest-wifi/users/:id?deviceId=
router.delete('/users/:id', requireWrite, async (req, res) => {
  const result = await withDevice(req, res, async (c) => {
    await c.removeHotspotUser(req.params.id);
    return { ok: true };
  });
  if (result !== undefined) res.json(result);
});

// ─── Active sessions ──────────────────────────────────────────────────────────

// GET /api/guest-wifi/active?deviceId=
router.get('/active', async (req, res) => {
  const result = await withDevice(req, res, (c) => c.getHotspotActive());
  if (result !== undefined) res.json(result);
});

// DELETE /api/guest-wifi/active/:id?deviceId= — kick a guest
router.delete('/active/:id', requireWrite, async (req, res) => {
  const result = await withDevice(req, res, async (c) => {
    await c.disconnectHotspotActive(req.params.id);
    return { ok: true };
  });
  if (result !== undefined) res.json(result);
});

// ─── Walled garden ────────────────────────────────────────────────────────────

router.get('/walled-garden', async (req, res) => {
  const result = await withDevice(req, res, (c) => c.getWalledGarden());
  if (result !== undefined) res.json(result);
});

router.post('/walled-garden', requireWrite, async (req, res) => {
  const { dstHost, comment } = req.body as { dstHost?: string; comment?: string };
  if (!dstHost || !dstHost.trim()) { res.status(400).json({ error: 'dstHost is required' }); return; }
  const result = await withDevice(req, res, async (c) => {
    await c.addWalledGardenEntry(dstHost.trim(), comment);
    return { ok: true };
  });
  if (result !== undefined) res.status(201).json(result);
});

router.delete('/walled-garden/:id', requireWrite, async (req, res) => {
  const result = await withDevice(req, res, async (c) => {
    await c.removeWalledGardenEntry(req.params.id);
    return { ok: true };
  });
  if (result !== undefined) res.json(result);
});

// ─── Server enable/disable/remove ─────────────────────────────────────────────

// Guarded: enabling a hotspot server changes how its interface filters traffic.
router.put('/servers/:id', requireWrite, async (req, res) => {
  const { disabled } = req.body as { disabled?: boolean };
  const deviceId = requestDeviceId(req);
  if (!deviceId) { res.status(400).json({ error: 'deviceId is required' }); return; }
  await withGuardedChange(deviceId, req, res,
    { kind: 'hotspot.server.toggle', summary: `${disabled ? 'Disable' : 'Enable'} hotspot server` },
    async (c) => { await c.setHotspotServerDisabled(req.params.id, !!disabled); return { ok: true }; });
});

// PUT /api/guest-wifi/portal?deviceId= { profile, theme: 'routeros' | 'mtm' } —
// the hotspot profile's login pages: RouterOS's own, or MikroMan's (#517).
router.put('/portal', requireWrite, async (req, res) => {
  const deviceId = requestDeviceId(req);
  if (!deviceId) { res.status(400).json({ error: 'deviceId is required' }); return; }
  const { profile, theme } = req.body as { profile?: string; theme?: PortalTheme };
  if (typeof profile !== 'string' || !profile) { res.status(400).json({ error: 'profile is required' }); return; }
  if (theme !== 'routeros' && theme !== 'mtm') { res.status(400).json({ error: 'theme must be routeros or mtm' }); return; }
  const device = await getDevice(deviceId);
  if (!device) { res.status(404).json({ error: 'Device not found' }); return; }
  await withGuardedChange(deviceId, req, res,
    { kind: 'hotspot.portal', summary: `${profile}: ${theme === 'mtm' ? "MikroMan's" : "RouterOS's"} login pages` },
    async (c) => {
      const p = (await c.getHotspotProfiles()).find((x) => x['name'] === profile);
      if (!p) throw Object.assign(new Error(`There is no hotspot profile ${profile}.`), { status: 404 });
      let steps = planPortal(p, theme, theme === 'mtm' ? await c.listFiles() : []);
      const done: typeof steps = [];
      const state: WriteState = { wrote: false };
      try {
        // The copy brings the router's own pages along: plan again to write over them.
        if (steps[0]?.command === '/file/copy') {
          await applySteps([steps[0]], (s) => c.writePortal(s.command, s.params), state);
          done.push(steps[0]);
          steps = planPortal(p, theme, await c.listFiles()).filter((s) => s.command !== '/file/copy');
        }
        await applySteps(steps, async (s) => { await c.writePortal(s.command, s.params); done.push(s); }, state);
      } catch (err) {
        throw afterWrites(err, state);
      }
      steps = done;
      return { message: theme === 'mtm' ? `${profile} shows MikroMan's login pages.` : `${profile} shows RouterOS's login pages.`, steps: steps.map((s) => s.description) };
    });
});

router.delete('/servers/:id', requireWrite, async (req, res) => {
  const deviceId = requestDeviceId(req);
  if (!deviceId) { res.status(400).json({ error: 'deviceId is required' }); return; }
  // Its guest SSID goes with it (#517): the CAPsMAN configuration it was
  // given to the APs as, and the virtual APs it put on this device's radios.
  await withGuardedChange(deviceId, req, res, { kind: 'hotspot.server.remove', summary: 'Remove hotspot server and its guest SSID' },
    async (c) => {
      const server = (await c.getHotspotServers()).find((x) => x['.id'] === req.params.id);
      const state: WriteState = { wrote: false };
      const removed: string[] = [];
      try {
        await applySteps([req.params.id], (id) => c.removeHotspotServer(id), state);
        const name = server?.['name'];
        if (name) {
          const cm = await readCapsman(c).catch(() => null);
          for (const live of Object.values(cm?.live ?? {})) {
            if (!live) continue;
            await applySteps(planCapsmanGuestRemoval(name, live), async (s) => { await c.writeCapsman(s.command, s.params); removed.push(s.description); }, state);
          }
          const aps = await c.guestVirtualAps(name).catch(() => [] as string[]);
          await applySteps(aps, async (ap) => { await c.removeWirelessInterface(ap); removed.push(`Remove the guest SSID's virtual AP ${ap}`); }, state);
        }
      } catch (err) {
        throw afterWrites(err, state);
      }
      return { ok: true, removed };
    });
});

export default router;
