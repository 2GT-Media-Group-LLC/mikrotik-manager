/**
 * Connect remote site (#567): routers behind NAT dial a hub over WireGuard,
 * and the hub becomes the jump host the manager reaches them through.
 *
 * Writes to the hub (its peer for a site, its SSH forwarding) run under
 * Change Guard and can be previewed (Review changes). The site's key pair is
 * made in the browser: only its public key comes here. See
 * services/remoteSites.ts, and docs/api.md for the contract.
 */
import { Router, type Request, type Response } from 'express';
import { query } from '../config/database';
import { requireAuth, requireWrite, isSiteScoped } from '../middleware/auth';
import { activeSite, targetSite } from '../middleware/site';
import { deviceSiteAccess, devicesDenied, roleInSite, strictId, writableSiteIds } from '../utils/siteAccess';
import { siteList, siteScopeDevices } from '../utils/siteScope';
import { decodedPath } from '../utils/requestPath';
import { presetCaller } from '../utils/presetAccess';
import { previewContext } from '../utils/previewContext';
import { nextFreeTunnelAddress } from '../utils/tunnelAddress';
import { deviceWriteLock } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { readManagementTunnel, tunnelWriteRule, type ManagementTunnel, type TunnelVerdict } from '../services/changeGuard/wireguardPath';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { liveForDevices } from '../services/liveCache';
import { resolveSiteChoice } from '../services/deviceSite';
import { createDeviceFromBody } from '../services/deviceCreation';
import { pollerService } from '../services/pollerRef';
import {
  createHubJumpHost, dropReservation, findHubJumpHost, forgetRemoteSite, forwardingChange, getHub, getRemoteSite,
  hubInterfaces, hubJumpHosts, hubTaken, interfaceAddresses, isWireguardKey, linkDevice, listRemoteSites, matchPeer,
  newJumpHostSite, parseEndpoint, parseSiteName, peerComment, privateEndpoint, readHub, reserveRemoteSite, siteStatus,
  siteToSiteTunnel, type HubDevice, type HubInterfaceView, type HubState, type RemoteSiteRow,
} from '../services/remoteSites';

const router = Router();
router.use(requireAuth);

const NOT_FOUND = 'Remote site not found';
const errText = (err: unknown) => (err as Error)?.message ?? String(err);
const ipOf = (cidr: string) => cidr.split('/')[0];

/**
 * The hub a request acts on: named in the body (a new site), in the path
 * (/hubs/:deviceId) or through the site's record (/:id). The site checks and
 * the device write lock below are on that hub, as for any write to it.
 */
const hubOf = new WeakMap<Request, number>();
const siteOf = new WeakMap<Request, RemoteSiteRow>();
router.use(async (req, res, next) => {
  const path = decodedPath(req);
  if (path === null) { res.status(400).json({ error: 'Malformed request path' }); return; }
  try {
    const hubPath = /^\/hubs\/([^/]+)(?:\/|$)/.exec(path);
    const sitePath = /^\/([^/]+)(?:\/|$)/.exec(path);
    if (req.method === 'POST' && (path === '' || path === '/')) {
      const id = strictId((req.body as { hub_device_id?: unknown } | undefined)?.hub_device_id);
      if (id) hubOf.set(req, id);
    } else if (hubPath) {
      const id = strictId(hubPath[1]);
      if (!id) { res.status(404).json({ error: 'Device not found' }); return; }
      hubOf.set(req, id);
    } else if (sitePath && sitePath[1] !== 'hubs') {
      const id = strictId(sitePath[1]);
      const row = id ? await getRemoteSite(id) : null;
      if (!row) { res.status(404).json({ error: NOT_FOUND }); return; }
      siteOf.set(req, row);
      hubOf.set(req, row.hub_device_id);
    }
  } catch {
    res.status(503).json({ error: 'Could not read the remote site.' });
    return;
  }
  next();
});
// A site-scoped account reaches only hubs in its own sites, with its role there.
router.use(deviceSiteAccess((req) => hubOf.get(req) ?? null));
// One write at a time per hub. Adding the site router as a device only connects to it.
router.use(deviceWriteLock((req) => (/\/add$/.test(decodedPath(req) ?? '') ? null : hubOf.get(req) ?? null)));
// A change shows straight away: the hub's cached summaries are dropped once it succeeds.
router.use((req, res, next) => {
  if (req.method === 'GET') return next();
  res.on('finish', () => {
    const id = hubOf.get(req);
    if (res.statusCode < 400 && id != null) void query(`DELETE FROM device_live_cache WHERE device_id = $1`, [id]).catch(() => {});
  });
  next();
});

/** Connect to the hub and run `fn`; null after a 502 is sent. */
async function onHub<T>(hub: DeviceRow, res: Response, what: string, fn: (c: DeviceCollector) => Promise<T>): Promise<T | null> {
  const c = new DeviceCollector(hub);
  try {
    await c.connect();
    return await fn(c);
  } catch (err) {
    res.status(502).json({ error: `Couldn't read ${hub.name}${what}: ${errText(err)}` });
    return null;
  } finally {
    c.disconnect();
  }
}

/**
 * The tunnel the manager reaches the hub through is left alone (#205): no
 * peer is added to it or taken from it here. False when refused (409 sent).
 */
async function tunnelGate(hub: DeviceRow, res: Response, rule: (t: ManagementTunnel) => TunnelVerdict): Promise<boolean> {
  const tunnel = await readManagementTunnel(hub);
  if (!tunnel?.interface) return true;
  const verdict = rule(tunnel);
  if (!verdict) return true;
  const reason = `${verdict.refuse} ${tunnel.reason}`;
  res.status(409).json({ error: reason, lockout: true, reason, management_tunnel: true });
  return false;
}

/** A hub reached through a jump host can't be one: the manager doesn't chain them yet. Null when fine. */
const chained = (hub: HubDevice): string | null => (hub.jump_host_id !== null
  ? `MikroTik Manager reaches ${hub.name} through a jump host, so it can't be a hub for remote sites yet: it can't go through two jump hosts in a row.`
  : null);

const publicRow = (r: RemoteSiteRow) => ({
  id: r.id, name: r.name, hub_device_id: r.hub_device_id, wg_interface: r.wg_interface,
  tunnel_address: r.tunnel_address, hub_tunnel_address: r.hub_tunnel_address, hub_endpoint: r.hub_endpoint,
  public_key: r.public_key, site_id: r.site_id, jump_host_id: r.jump_host_id, device_id: r.device_id,
  created_by: r.created_by, created_at: r.created_at,
});

// GET /api/remote-sites — the sites whose hub the account can see; with a
// site chosen, those with their hub, their site or their device in it.
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const rows = (await listRemoteSites()).filter((r) => roleInSite(req.user!, r.hub_site_id) !== null
    && (!sites || [r.hub_site_id, r.site_id, r.device_site_id].some((s) => s != null && sites.includes(Number(s)))));
  res.json(rows.map((r) => ({ ...publicRow(r), hub_name: r.hub_name, device_name: r.device_name })));
});

interface HubLive { interfaces: HubInterfaceView[]; forwarding: string | null }

// GET /api/remote-sites/hubs[?refresh=1] — routers that can be a hub: online,
// with a WireGuard interface. Read from each router, a few at a time, and kept
// for a minute (#302); `refreshing` says a read is still running.
router.get('/hubs', async (req, res) => {
  const where = siteScopeDevices(activeSite(req));
  const devices = await query<HubDevice>(
    `SELECT * FROM devices WHERE status = 'online' AND NOT ssh_only ${where ? `AND ${where}` : ''} ORDER BY name`);
  const live = await liveForDevices<HubLive>('remote-site-hubs', devices, async (c) => {
    const state = await readHub(c);
    const ssh = await c.getSshSettings().catch(() => null);
    return { interfaces: hubInterfaces(state), forwarding: ssh?.['forwarding-enabled'] ?? null };
  }, { maxAgeMs: 60_000, refresh: req.query.refresh === '1', waitMs: 3000 });
  const jumps = await hubJumpHosts(devices);
  res.json(devices.map((d) => {
    const e = live.get(d.id)!;
    const j = jumps.get(d.id);
    const forwarding = e.data?.forwarding ?? null;
    return {
      device_id: d.id, name: d.name, ip_address: d.ip_address, site_id: d.site_id,
      interfaces: e.data?.interfaces ?? [],
      ssh_forwarding: forwarding,
      forwarding_on: forwarding === null ? null : forwardingChange(forwarding) === null,
      jump_host: j ? { id: j.id, name: j.name } : null,
      problem: chained(d),
      fetched_at: e.fetchedAt, refreshing: e.refreshing, error: e.error,
    };
  }).filter((h) => h.refreshing || h.error || h.interfaces.length > 0));
});

// POST /api/remote-sites — add a site's peer on the hub, under Change Guard,
// and keep its record. Body: hub_device_id, wg_interface, name, public_key,
// site_id?, endpoint?, hub_address?.
router.post('/', requireWrite, async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const hubId = strictId(b.hub_device_id);
  if (!hubId) return res.status(400).json({ error: 'hub_device_id must be the id of the hub router.' });
  const name = parseSiteName(b.name);
  if (!name) return res.status(400).json({ error: 'Name the site with 1 to 100 characters.' });
  if (!isWireguardKey(b.public_key)) {
    return res.status(400).json({ error: "public_key must be the site's WireGuard public key: 44 characters of base64, ending in =." });
  }
  const key = b.public_key;
  const iface = typeof b.wg_interface === 'string' ? b.wg_interface.trim() : '';
  if (!iface) return res.status(400).json({ error: "wg_interface must name one of the hub's WireGuard interfaces." });
  const given = (v: unknown) => v !== undefined && v !== null && v !== '';
  const endpoint = given(b.endpoint) ? parseEndpoint(b.endpoint) : null;
  if (given(b.endpoint) && !endpoint) {
    return res.status(400).json({ error: 'endpoint must be the host name or IP address sites dial the hub at, without a port.' });
  }
  const chosen = await resolveSiteChoice(req.user ?? {}, { site_id: b.site_id });
  if (!chosen.ok) return res.status(chosen.status).json({ error: chosen.error });
  const target = chosen.named ? { ok: true as const, siteId: chosen.siteId } : targetSite(req);
  if (!target.ok) return res.status(target.status).json({ error: target.error });

  const hub = await getHub(hubId);
  if (!hub) return res.status(404).json({ error: 'Device not found' });
  const refused = chained(hub);
  if (refused) return res.status(409).json({ error: refused });
  const state = await onHub<HubState>(hub, res, '', (c) => readHub(c));
  if (!state) return;
  const wg = state.interfaces.find((i) => i.name === iface);
  if (!wg) return res.status(400).json({ error: `${hub.name} has no WireGuard interface called ${iface}.` });
  const s2s = await siteToSiteTunnel(hub.id, iface);
  if (s2s) return res.status(409).json({ error: `${iface} is the site-to-site tunnel ${s2s}. Use another WireGuard interface on ${hub.name} for remote sites.` });

  const addresses = interfaceAddresses(state, iface);
  const v4 = addresses.filter((a) => !a.includes(':'));
  let hubCidr: string;
  if (given(b.hub_address)) {
    const want = String(b.hub_address).trim();
    if (!addresses.includes(want)) return res.status(400).json({ error: `hub_address must be one of ${iface}'s addresses: ${addresses.join(', ') || 'it has none'}.` });
    hubCidr = want;
  } else if (v4.length === 1) {
    hubCidr = v4[0];
  } else if (v4.length > 1) {
    return res.status(400).json({ error: `${iface} has several IPv4 addresses (${v4.join(', ')}). Say in which subnet sites get their addresses with hub_address.` });
  } else if (addresses.length) {
    hubCidr = addresses[0];
  } else {
    return res.status(400).json({ error: `${iface} has no address on ${hub.name}. Give it one first, such as 10.255.0.1/24: sites get theirs in its subnet.` });
  }
  if (wg['public-key'] === key) return res.status(409).json({ error: `That is ${hub.name}'s own key. Make a new key for the site.` });
  const twin = state.peers.find((p) => p['public-key'] === key);
  if (twin) return res.status(409).json({ error: `${hub.name} already has a peer with this key (on ${twin.interface}). Make a new key for each site.` });
  // Checked before anything is written, so a full subnet or an IPv6 one is a clear refusal.
  const pre = nextFreeTunnelAddress(hubCidr, hubTaken(state, iface));
  if (!pre.ok) return res.status(pre.status).json({ error: pre.error });
  if (!await tunnelGate(hub, res, (t) => tunnelWriteRule(t, { targetIface: iface }))) return;

  const hubEndpoint = endpoint ?? hub.ip_address;
  const warnings: string[] = [];
  if (!endpoint && privateEndpoint(hub.ip_address)) {
    warnings.push(`MikroTik Manager reaches ${hub.name} at ${hub.ip_address}, a private address that sites on the internet can't dial. Give the hub's public address or host name as the endpoint.`);
  }
  if (wg.disabled === 'true') warnings.push(`${iface} is disabled on ${hub.name}: sites can't connect until it is enabled.`);

  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.add', summary: `Add remote site ${name} to ${hub.name}`,
      change: { kind: 'path-object.change', name: iface, what: 'Adding a WireGuard peer' } },
    async (c) => {
      // The address is kept only once Change Guard lets the change run, and
      // given back if the hub refuses the peer. Another site added meanwhile
      // gets the next one (the hub lock); losing a race on the key refuses.
      const reserved = await reserveRemoteSite({
        name, hubDeviceId: hub.id, wgInterface: iface, hubCidr, taken: hubTaken(state, iface),
        publicKey: key, siteId: target.siteId, hubEndpoint: endpoint, createdBy: req.user?.username ?? null,
      });
      if (!reserved.ok) throw new Error(reserved.error);
      const { row, pick } = reserved;
      try {
        // The site dials in: no endpoint, so the hub answers wherever it calls from.
        await c.addWireGuardPeer({ interface: iface, 'public-key': key, 'allowed-address': `${pick.address}/32`, comment: peerComment(row.id) });
      } catch (err) {
        await dropReservation(row.id).catch(() => undefined);
        throw err;
      }
      return {
        message: `${hub.name} is ready for ${name}. Run the script on the site's router.`,
        remote_site: publicRow(row),
        script: {
          tunnelAddress: pick.cidr,
          hubPublicKey: wg['public-key'],
          hubEndpoint,
          hubPort: Number(wg['listen-port']),
          hubTunnelAddress: ipOf(hubCidr),
        },
        warnings,
      };
    });
});

// POST /api/remote-sites/hubs/:deviceId/forwarding — let the hub forward the
// manager's connections (/ip ssh forwarding-enabled), under Change Guard, and
// make sure there is a jump host for it: the one that names it as its router,
// else one at its address, else one made from its own login.
router.post('/hubs/:deviceId/forwarding', requireWrite, async (req, res) => {
  const hub = await getHub(hubOf.get(req)!);
  if (!hub) return res.status(404).json({ error: 'Device not found' });
  const refused = chained(hub);
  if (refused) return res.status(409).json({ error: refused });
  const ssh = await onHub(hub, res, "'s SSH settings", (c) => c.getSshSettings());
  if (!ssh) return;
  const current = ssh['forwarding-enabled'];
  const existing = await findHubJumpHost(hub);
  let jumpSite: number | null = null;
  if (!existing) {
    const where = newJumpHostSite(presetCaller(req.user), hub);
    if (!where.ok) return res.status(403).json({ error: where.error });
    jumpSite = where.siteId;
  }
  const jumpHost = async () => {
    if (existing) return { id: existing.id, name: existing.name, created: false };
    if (previewContext()) return null;
    const made = await createHubJumpHost(hub, jumpSite);
    return { id: made.id, name: made.name, created: true };
  };
  const value = forwardingChange(current);
  if (value === null) {
    return res.json({ message: `${hub.name} already forwards connections.`, forwarding: current, changed: false, jump_host: await jumpHost() });
  }
  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.forwarding', summary: `Turn on SSH forwarding on ${hub.name} for remote sites` },
    async (c) => {
      await c.setSshForwarding(value);
      return { message: `${hub.name} now forwards connections, so the manager can reach sites through it.`, forwarding: value, changed: true, jump_host: await jumpHost() };
    });
});

// GET /api/remote-sites/:id/status — the hub's peer for the site, read now.
router.get('/:id/status', async (req, res) => {
  const row = siteOf.get(req)!;
  const hub = (await getHub(row.hub_device_id))!;
  const peers = await onHub(hub, res, '', (c) => c.getWireGuardPeers());
  if (!peers) return;
  const status = siteStatus(row, peers);
  return res.json({ id: row.id, ...status, device_id: row.device_id, ready_to_add: status.state === 'connected' && row.device_id === null });
});

// POST /api/remote-sites/:id/add — once the site has connected, add its
// router as a device reached through the hub's jump host. Body: the login,
// as Add Device takes it; the address and route are the tunnel's.
router.post('/:id/add', requireWrite, async (req, res) => {
  const row = siteOf.get(req)!;
  if (row.device_id !== null) return res.status(409).json({ error: `${row.name} is already added as a device.`, code: 'already_added' });
  const hub = (await getHub(row.hub_device_id))!;
  const peers = await onHub(hub, res, '', (c) => c.getWireGuardPeers());
  if (!peers) return;
  const status = siteStatus(row, peers);
  if (status.state !== 'connected') {
    return res.status(409).json({
      error: status.state === 'missing'
        ? `${status.reason} Remove ${row.name} and connect it again.`
        : `${row.name} hasn't connected to ${hub.name} yet. Run the script on its router, then try again.`,
      code: 'not_connected', state: status.state,
    });
  }
  const jump = await findHubJumpHost(hub);
  if (!jump) {
    return res.status(409).json({
      error: `${hub.name} isn't a jump host yet. Turn on its SSH forwarding first, which also sets it up as one.`, code: 'hub_not_jump_host',
    });
  }
  const chosen = row.site_id !== null
    ? await resolveSiteChoice(req.user ?? {}, { site_id: row.site_id })
    : { ok: true as const, named: false, siteId: null };
  if (!chosen.ok) return res.status(chosen.status).json({ error: chosen.error });
  const target = chosen.named ? { ok: true as const, siteId: chosen.siteId } : targetSite(req);
  if (!target.ok) return res.status(target.status).json({ error: target.error });

  const body = { ...(req.body ?? {}) } as Record<string, unknown>;
  for (const k of ['site_id', 'site_name', 'group_name', 'force_add']) delete body[k];
  body.ip_address = ipOf(row.tunnel_address);
  body.jump_host_id = jump.id;
  if (typeof body.name !== 'string' || !body.name.trim()) body.name = row.name;
  const result = await createDeviceFromBody(body, pollerService, {
    requestingUserRole: isSiteScoped(req.user) ? 'operator' : req.user?.role,
    presetCaller: presetCaller(req.user),
    siteId: target.siteId,
    allowedSites: writableSiteIds(req.user?.siteRoles),
  });
  if (!result.ok) return res.status(result.status).json(result.body);
  const deviceId = Number(result.body.id);
  const linked = await linkDevice(row.id, deviceId, jump.id);
  return res.status(result.status).json({
    ...result.body,
    remote_site: publicRow({ ...row, ...(linked ? { device_id: deviceId, jump_host_id: jump.id } : {}) }),
    ...(linked ? {} : { warning: `That router is already another remote site's device, so ${row.name} isn't linked to it.` }),
  });
});

// DELETE /api/remote-sites/:id — take the site's peer off the hub, under
// Change Guard, then remove its device and record. A peer that is no longer
// what was added is left alone, and the site stays, until someone looks.
router.delete('/:id', requireWrite, async (req, res) => {
  const row = siteOf.get(req)!;
  if (row.device_id !== null && (await devicesDenied(req.user!, [row.device_id], 'operator')).length) {
    return res.status(403).json({ error: `You need operator access to ${row.name}'s device to remove the site.` });
  }
  const hub = (await getHub(row.hub_device_id))!;
  const peers = await onHub(hub, res, ` to remove the site's peer`, (c) => c.getWireGuardPeers());
  if (!peers) return;
  const m = matchPeer(row, peers);
  const removed = row.device_id !== null;
  if (m.state === 'changed') {
    return res.status(409).json({
      error: `${hub.name}'s peer for ${row.name} has changed since it was added, so it is left alone. ${m.reason} `
        + 'Remove or fix it on the hub (Network Services → WireGuard), then remove the site again.',
      code: 'peer_changed',
    });
  }
  if (m.state === 'missing') {
    await forgetRemoteSite(row);
    return res.json({ message: `${row.name} is removed. ${hub.name} had no peer for it any more.`, peer: 'missing', device_removed: removed });
  }
  if (!await tunnelGate(hub, res, (t) => tunnelWriteRule(t, { peerId: m.peer['.id'] }))) return;
  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.remove', summary: `Remove remote site ${row.name} from ${hub.name}`,
      change: { kind: 'path-object.change', name: row.wg_interface, what: 'Removing a WireGuard peer' } },
    async (c) => {
      await c.removeWireGuardPeer(m.peer['.id']);
      await forgetRemoteSite(row);
      return { message: `${row.name} is removed, and its peer is gone from ${hub.name}.`, peer: 'removed', device_removed: removed };
    });
});

export default router;
