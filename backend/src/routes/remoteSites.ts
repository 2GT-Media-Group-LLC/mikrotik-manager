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
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite, isSiteScoped, type AuthPayload } from '../middleware/auth';
import { activeSite, targetSite } from '../middleware/site';
import { deviceSiteAccess, devicesDenied, roleInSite, roleOnDevice, strictId, writableSiteIds } from '../utils/siteAccess';
import { siteList, siteScopeDevices } from '../utils/siteScope';
import { decodedPath } from '../utils/requestPath';
import { presetCaller } from '../utils/presetAccess';
import { requireRemoteSites } from '../utils/remoteSiteAccess';
import { previewContext } from '../utils/previewContext';
import { nextFreeTunnelAddress } from '../utils/tunnelAddress';
import { inSubnets, parseSiteSubnets } from '../utils/siteSubnets';
import type { PlannedChange } from '../services/changeGuard/analyzeChange';
import { deviceWriteLock } from '../services/changeGuard/deviceLock';
import { GuardedRefusal, withGuardedChange } from '../services/changeGuard/guardedRoute';
import { readManagementTunnel, tunnelWriteRule, type ManagementTunnel, type TunnelVerdict } from '../services/changeGuard/wireguardPath';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { liveForDevices } from '../services/liveCache';
import { resolveSiteChoice } from '../services/deviceSite';
import { createDeviceFromBody, loadCredentialPreset, type CreateDeviceResult } from '../services/deviceCreation';
import { pollerService } from '../services/pollerRef';
import { removeDevice } from '../services/deviceRemoval';
import { logSafe } from '../utils/logSafe';
import {
  beingAdded, claimHubJumpHost, createHubJumpHost, doneAdding, dropReservation, expiredStatus, expiryFailing, findHubJumpHost, forgetRemoteSite, forwardingChange,
  getHub, getRemoteSite, hubInterfaces, hubJumpHosts, hubTaken, interfaceAddresses, isWireguardKey, keyRefusal, linkAddedRouters, linkDevice,
  listRemoteSites, matchPeer, newJumpHostSite, noteFirstConnection, parseEndpoint, parseSiteName, peerComment, privateEndpoint, readHub,
  applySiteRoutes, devicesBehindSites, hubNetworks, planSiteRoutes, readHubPeers, removeSiteRoutes, reserveRemoteSite, siteAllowed, sitesAddresses,
  siteRoutes, siteStatus, siteToSiteTunnel, startAdding, storeSubnets, subnetRefusal,
  type HubClaim, type HubDevice, type HubInterfaceView, type HubJumpHost, type HubState, type RemoteSiteRow, type SiteStatus,
} from '../services/remoteSites';

const router = Router();
router.use(requireAuth);
router.use(requireRemoteSites);

const NOT_FOUND = 'Remote site not found';
const errText = (err: unknown) => (err as Error)?.message ?? String(err);
const ipOf = (cidr: string) => cidr.split('/')[0];
/** The longest interface name the record keeps (remote_sites.wg_interface). */
const MAX_IFACE = 64;
/** How long Add waits for the site router's login check through the hub; shortened by tests. */
export const addLoginTimeout = { ms: 45_000 };
/** The API ports the site script's firewall rule opens to the hub (22 is opened too, for SSH only). */
const TUNNEL_API_PORTS = [8728, 8729];
const TUNNEL_PORTS_REASON = 'The API login uses port 8728 (API) or 8729 (API-SSL); the tunnel also opens 22, but only for SSH.';
/**
 * Sites whose add gave up waiting (504) while its login check still runs, by
 * the add mark it holds: a retry is told to wait for it, and it clears the
 * mark once it ends.
 */
const lateAdds = new Map<number, string>();

/** A port as Add Device would take it, or null when none (or not a port: Add Device says why). */
const portGiven = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(typeof v === 'string' ? v.trim() : v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
};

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
    } else if (sitePath && sitePath[1] !== 'hubs' && !(req.method === 'GET' && path === '/status')) {
      // Only GET /status is the batched read; any other method or deeper path
      // under 'status' is looked up as a site id, and so not found.
      const id = strictId(sitePath[1]);
      const row = id ? await getRemoteSite(id) : null;
      // A site whose hub the account can't see is not found, in the same words as one that doesn't exist.
      if (!row || (req.user && await roleOnDevice(req.user, row.hub_device_id) === null)) {
        res.status(404).json({ error: NOT_FOUND });
        return;
      }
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
  ? `MikroMan reaches ${hub.name} through a jump host, so it can't be a hub for remote sites yet: it can't go through two jump hosts in a row.`
  : null);

/**
 * What to say when the hub's jump host doesn't end up naming the hub
 * (jump_hosts.device_id): it names another router, and is left so; or it
 * names none and this account may not set it, so who may is named. Nothing
 * when it names the hub.
 */
const unclaimed = (c: HubClaim, j: HubJumpHost, hub: HubDevice): string[] => {
  if (c.state === 'other_router') {
    return [`The jump host ${j.name}, at ${hub.name}'s address, names another router as the one it is, so it was left as it is. `
      + `Change its managed router under Security & Access → Credentials → Jump Hosts if ${hub.name} is that router.`];
  }
  if (c.state === 'not_allowed') {
    return [`The jump host ${j.name}, at ${hub.name}'s address, doesn't name ${hub.name} as its managed router yet, and only ${c.ask} can set that. `
      + `Ask one to set its Managed router to ${hub.name} under Security & Access → Credentials → Jump Hosts, so devices reached through it go up to ${hub.name} for alerts.`];
  }
  return [];
};

/** Whether its expiry keeps failing (3 tries or more), and why: GET / and the status routes say so. */
const failingFields = (r: Parameters<typeof expiryFailing>[0]) => {
  const reason = expiryFailing(r);
  return { expiry_failing: reason !== null, expiry_failing_reason: reason };
};

const publicRow = (r: RemoteSiteRow) => ({
  id: r.id, name: r.name, hub_device_id: r.hub_device_id, wg_interface: r.wg_interface,
  tunnel_address: r.tunnel_address, hub_tunnel_address: r.hub_tunnel_address, hub_endpoint: r.hub_endpoint,
  public_key: r.public_key, site_id: r.site_id, jump_host_id: r.jump_host_id, device_id: r.device_id,
  has_device: r.device_id !== null,
  subnets: r.lan_subnets ?? [],
  created_by: r.created_by, created_at: r.created_at,
  first_connected_at: r.first_connected_at, expired_at: r.expired_at, expiry_refused: r.expiry_refused,
  ...failingFields(r),
});

type ListedSite = Awaited<ReturnType<typeof listRemoteSites>>[number];

/** The sites whose hub the account can see; with a site chosen, those with their hub, their site or their device in it. */
async function visibleSites(req: Request): Promise<ListedSite[]> {
  const sites = siteList(activeSite(req));
  return (await listRemoteSites()).filter((r) => roleInSite(req.user!, r.hub_site_id) !== null
    && (!sites || [r.hub_site_id, r.site_id, r.device_site_id].some((s) => s != null && sites.includes(Number(s)))));
}

/**
 * Whether the account may see the site's router: only one that can see the
 * router's site is pointed to it. Whether there is one is said to all.
 */
const routerSeen = (user: AuthPayload, r: Pick<ListedSite, 'device_id' | 'device_site_id'>) =>
  r.device_id !== null && roleInSite(user, r.device_site_id) !== null;

/** A site's status as the routes give it, its router's id only when `seen`. */
const statusBody = (row: RemoteSiteRow, status: SiteStatus, seen: boolean) => ({
  id: row.id, ...status, device_id: seen ? row.device_id : null, has_device: row.device_id !== null,
  ready_to_add: status.state === 'connected' && row.device_id === null,
  ...failingFields(row),
});

// GET /api/remote-sites — the sites whose hub the account can see; with a
// site chosen, those with their hub, their site or their device in it.
router.get('/', async (req, res) => {
  // A router added by its own address is matched to its site here; a failure only leaves it "Not added yet".
  await linkAddedRouters().catch((e) => console.warn(`[remote-sites] matching added routers failed: ${logSafe(errText(e))}`));
  const rows = await visibleSites(req);
  const behind = await devicesBehindSites(rows);
  res.json(rows.map((r) => {
    // The site's router is named, and pointed to, only for an account that can see its site.
    const seen = routerSeen(req.user!, r);
    return {
      ...publicRow(r), device_id: seen ? r.device_id : null, hub_name: r.hub_name, device_name: seen ? r.device_name : null,
      devices_behind: behind.get(r.id)?.length ?? 0,
      // The one state known without reading the hub; the others come from /status.
      state: r.expired_at !== null ? 'expired' as const : null,
    };
  }));
});

// GET /api/remote-sites/status[?hub=<id>] — the status of every site GET /
// lists (or of those on one hub), for a list that shows them all: each hub's
// peers are read once for all its sites, a few hubs at a time, and kept for
// 30 seconds (#302), so a list open in several browsers doesn't read a hub
// once per site and per browser. A write to the hub drops what was kept.
router.get('/status', async (req, res) => {
  let hubId: number | null = null;
  if (req.query.hub !== undefined) {
    hubId = strictId(req.query.hub);
    if (!hubId) return res.status(400).json({ error: 'hub must be the id of a hub router.' });
  }
  const rows = (await visibleSites(req)).filter((r) => hubId === null || r.hub_device_id === hubId);
  // An expired site's peer is gone: its hub is read only for its other sites.
  const hubIds = [...new Set(rows.filter((r) => r.expired_at === null).map((r) => r.hub_device_id))];
  const hubs = hubIds.length ? await query<HubDevice>(`SELECT * FROM devices WHERE id = ANY($1::int[])`, [hubIds]) : [];
  const live = await liveForDevices('remote-site-peers', hubs, (c) => readHubPeers(c), { maxAgeMs: 30_000, waitMs: 3000 });
  const out = [];
  for (const r of rows) {
    if (r.expired_at !== null) {
      out.push({ id: r.id, hub_device_id: r.hub_device_id, status: statusBody(r, expiredStatus(r), routerSeen(req.user!, r)),
        fetched_at: null, refreshing: false, error: null });
      continue;
    }
    const e = live.get(r.hub_device_id);
    const status = e?.data ? siteStatus(r, e.data) : null;
    if (status) await noteFirstConnection(r, status, { id: r.hub_device_id, name: r.hub_name });
    out.push({
      id: r.id, hub_device_id: r.hub_device_id,
      status: status ? statusBody(r, status, routerSeen(req.user!, r)) : null,
      fetched_at: e?.fetchedAt ?? null, refreshing: e?.refreshing ?? false, error: e?.error ?? null,
    });
  }
  res.json(out);
});

interface HubLive { interfaces: HubInterfaceView[]; forwarding: string | null; networks?: string[] }

// GET /api/remote-sites/hubs[?refresh=1] — routers that can be a hub: online,
// with a WireGuard interface. Read from each router, a few at a time, and kept
// for a minute (#302); `refreshing` says a read is still running. Only routers
// are read, and any device that already is a site's hub.
router.get('/hubs', async (req, res) => {
  const where = siteScopeDevices(activeSite(req));
  const devices = await query<HubDevice>(
    `SELECT * FROM devices WHERE status = 'online' AND NOT ssh_only
        AND (device_type = 'router' OR id IN (SELECT hub_device_id FROM remote_sites))
        ${where ? `AND ${where}` : ''} ORDER BY name`);
  const live = await liveForDevices<HubLive>('remote-site-hubs', devices, async (c) => {
    const state = await readHub(c);
    const ssh = await c.getSshSettings().catch(() => null);
    return { interfaces: hubInterfaces(state), forwarding: ssh?.['forwarding-enabled'] ?? null, networks: hubNetworks(state) };
  }, { maxAgeMs: 60_000, refresh: req.query.refresh === '1', waitMs: 3000 });
  const jumps = await hubJumpHosts(devices);
  res.json(devices.map((d) => {
    const e = live.get(d.id)!;
    const j = jumps.get(d.id);
    const forwarding = e.data?.forwarding ?? null;
    return {
      device_id: d.id, name: d.name, ip_address: d.ip_address, site_id: d.site_id,
      interfaces: e.data?.interfaces ?? [],
      networks: e.data?.networks ?? [],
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
// site_id?, endpoint?, hub_address?, subnets? (the networks behind it, #711).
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
  if (!iface || iface.length > MAX_IFACE) return res.status(400).json({ error: "wg_interface must name one of the hub's WireGuard interfaces." });
  const given = (v: unknown) => v !== undefined && v !== null && v !== '';
  const endpoint = given(b.endpoint) ? parseEndpoint(b.endpoint) : null;
  if (given(b.endpoint) && !endpoint) {
    return res.status(400).json({ error: 'endpoint must be the host name or IP address sites dial the hub at, without a port.' });
  }
  const lans = parseSiteSubnets(b.subnets);
  if (!lans.ok) return res.status(400).json({ error: lans.error });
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
  // Checked before Change Guard starts, as the reservation inside checks them
  // again: a key another site holds (its peer maybe removed by hand), and an
  // address the hub, its peers or another site holds, so a full subnet or an
  // IPv6 one is a clear refusal and no revert is armed for nothing.
  const held = await keyRefusal(key);
  if (held) return res.status(409).json({ error: held });
  const pre = nextFreeTunnelAddress(hubCidr, [...hubTaken(state, iface), ...await sitesAddresses(hub.id, iface)]);
  if (!pre.ok) return res.status(pre.status).json({ error: pre.error });
  const routed = await subnetRefusal(hub, state, iface, hubCidr, lans.subnets, null);
  if (routed) return res.status(409).json({ error: routed });
  if (lans.subnets.length) {
    // No site has id 0, so none of the routes there are this one's yet.
    const plan = await onHub(hub, res, "'s routes", (c) => planSiteRoutes(c, { id: 0, wg_interface: iface }, lans.subnets, hub.name));
    if (!plan) return;
    if (!plan.ok) return res.status(409).json({ error: plan.error });
  }
  if (!await tunnelGate(hub, res, (t) => tunnelWriteRule(t, { targetIface: iface }))) return;

  const hubEndpoint = endpoint ?? hub.ip_address;
  const warnings: string[] = [];
  if (!endpoint && privateEndpoint(hub.ip_address)) {
    warnings.push(`MikroMan reaches ${hub.name} at ${hub.ip_address}, a private address that sites on the internet can't dial. Give the hub's public address or host name as the endpoint.`);
  }
  if (wg.disabled === 'true') warnings.push(`${iface} is disabled on ${hub.name}: sites can't connect until it is enabled.`);

  // The record is kept from the moment Change Guard lets the change run (its
  // id is in the peer's comment), and given back if the hub refuses the peer
  // or Change Guard puts the hub back.
  let reservedId: number | null = null;
  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.add', summary: `Add remote site ${name} to ${hub.name}`,
      change: withRoutes({ kind: 'path-object.change', name: iface, what: 'Adding a WireGuard peer' }, iface, lans.subnets) },
    async (c) => {
      // Another site added meanwhile gets the next address (the hub lock);
      // one that took this key, or the last address, meanwhile refuses.
      const reserved = await reserveRemoteSite({
        name, hubDeviceId: hub.id, wgInterface: iface, hubCidr, taken: hubTaken(state, iface),
        publicKey: key, siteId: target.siteId, hubEndpoint: endpoint, createdBy: req.user?.username ?? null, subnets: lans.subnets,
      });
      if (!reserved.ok) throw new GuardedRefusal(reserved.status, { error: reserved.error });
      const { row, pick } = reserved;
      reservedId = row.id;
      const peer = { interface: iface, 'public-key': key, 'allowed-address': siteAllowed(row).join(','), comment: peerComment(row.id) };
      try {
        // The site dials in: no endpoint, so the hub answers wherever it calls from.
        await c.addWireGuardPeer(peer);
      } catch (err) {
        // A lost answer doesn't mean the hub refused it: the peer is looked
        // for, and the record kept if it is there, or if the hub can't be read
        // to tell (a record with no peer shows as missing and can be removed;
        // a peer with no record could not).
        const peers = await c.getWireGuardPeers().catch(() => null);
        const added = peers ? matchPeer(row, peers).state === 'ok' : null;
        if (added !== true) {
          if (added === false) {
            reservedId = null;
            await dropReservation(row.id).catch(() => undefined);
          }
          throw err;
        }
      }
      if (lans.subnets.length) {
        try {
          const plan = await planSiteRoutes(c, row, lans.subnets, hub.name);
          if (!plan.ok) throw new Error(plan.error);
          await applySiteRoutes(c, row, plan.plan);
        } catch (err) {
          // Not half a site: what went on comes off, and the record goes only once it has.
          const gone = await takeOffHub(c, row).then(() => true, () => false);
          if (gone) {
            reservedId = null;
            await dropReservation(row.id).catch(() => undefined);
          }
          throw err;
        }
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
          subnets: lans.subnets,
        },
        warnings,
      };
    },
    undefined,
    {
      afterReverting: async ({ mayHaveFired }) => {
        if (reservedId === null) return {};
        if (mayHaveFired) {
          // The peer may or may not still be there: the record stays, and its status says which.
          return { message: `Change Guard may have put ${hub.name} back as it was. Check ${name}'s status: if its peer is missing, remove the site and connect it again.` };
        }
        await dropReservation(reservedId);
        return {
          message: `Change Guard is putting ${hub.name} back as it was, so ${name} wasn't added. Try again once ${hub.name} answers.`,
          remote_site: null, script: null,
        };
      },
    });
});

/** A change to the site's peer, with the routes it brings, for Change Guard to check them against its own way to the hub. */
const withRoutes = (change: PlannedChange, iface: string, dsts: string[]): PlannedChange => (dsts.length
  ? { kind: 'batch', changes: [change, ...dsts.map((dstAddress) => ({ kind: 'route.add' as const, dstAddress, gateway: iface }))] }
  : change);

/** Take a site's routes and its peer off the hub, the peer only while it is still the site's. */
async function takeOffHub(c: DeviceCollector, row: RemoteSiteRow): Promise<void> {
  await removeSiteRoutes(c, row.id);
  const m = matchPeer(row, await c.getWireGuardPeers());
  if (m.state === 'changed') throw new Error(m.reason);
  if (m.state === 'ok') await c.removeWireGuardPeer(m.peer['.id']);
}

// POST /api/remote-sites/hubs/:deviceId/forwarding — let the hub forward the
// manager's connections (/ip ssh forwarding-enabled), under Change Guard, and
// make sure there is a jump host for it that its own site's devices may use:
// the one that names it as its router, else one at its address, else one made
// from its own login. Made, or named the hub's, only once forwarding stands.
router.post('/hubs/:deviceId/forwarding', requireWrite, async (req, res) => {
  const hub = await getHub(hubOf.get(req)!);
  if (!hub) return res.status(404).json({ error: 'Device not found' });
  const refused = chained(hub);
  if (refused) return res.status(409).json({ error: refused });
  const ssh = await onHub(hub, res, "'s SSH settings", (c) => c.getSshSettings());
  if (!ssh) return;
  const current = ssh['forwarding-enabled'];
  const existing = await findHubJumpHost(hub, hub.site_id);
  let jumpSite: number | null = null;
  if (!existing) {
    const where = newJumpHostSite(presetCaller(req.user), hub);
    if (!where.ok) return res.status(403).json({ error: where.error });
    jumpSite = where.siteId;
  }
  const shown = (j: HubJumpHost, created: boolean) => ({ id: j.id, name: j.name, created });
  /** The hub's jump host, found or made, and what to say about it. Not for a preview: it writes. */
  const jumpHost = async () => {
    const warnings: string[] = [];
    const made = existing ? { ...existing, created: false, pinned: true } : await createHubJumpHost(hub, jumpSite);
    if (made.created && !made.pinned) {
      warnings.push(`${hub.name}'s SSH host key isn't pinned yet, so its jump host ${made.name} will trust the first key it is shown. `
        + 'Check that key under Security & Access → Credentials → Jump Hosts.');
    }
    if (!made.created) warnings.push(...unclaimed(await claimHubJumpHost(made, hub.id, req.user), made, hub));
    return { jump_host: shown(made, made.created), warnings };
  };
  const before = { jump_host: existing ? shown(existing, false) : null, warnings: [] as string[] };
  const value = forwardingChange(current);
  if (value === null) {
    return res.json({ message: `${hub.name} already forwards connections.`, forwarding: current, changed: false,
      ...(previewContext() ? before : await jumpHost()) });
  }
  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.forwarding', summary: `Turn on SSH forwarding on ${hub.name} for remote sites` },
    async (c) => {
      await c.setSshForwarding(value);
      return { message: `${hub.name} now forwards connections, so the manager can reach sites through it.`, forwarding: value, changed: true, ...before };
    },
    undefined,
    {
      afterApplied: jumpHost,
      afterReverting: async () => ({
        message: existing
          ? `Change Guard is putting ${hub.name}'s SSH settings back as they were.`
          : `Change Guard is putting ${hub.name}'s SSH settings back as they were, so no jump host was made for it.`,
      }),
    });
});

// GET /api/remote-sites/:id/status — the hub's peer for the site, read now
// (the wizard's wait for the first handshake). Its router is pointed to as
// GET / does: only for an account that can see the router's site.
router.get('/:id/status', async (req, res) => {
  const row = siteOf.get(req)!;
  const seen = row.device_id !== null && await roleOnDevice(req.user!, row.device_id) !== null;
  // Its peer is gone: nothing to read.
  if (row.expired_at !== null) return res.json(statusBody(row, expiredStatus(row), seen));
  const hub = (await getHub(row.hub_device_id))!;
  const peers = await onHub(hub, res, '', (c) => c.getWireGuardPeers());
  if (!peers) return;
  const status = siteStatus(row, peers);
  await noteFirstConnection(row, status, hub);
  return res.json(statusBody(row, status, seen));
});

// POST /api/remote-sites/:id/add — once the site has connected, add its
// router as a device reached through the hub's jump host. Body: the login,
// as Add Device takes it; the address and route are the tunnel's. While one
// add of a site runs, a second is told so (already_adding); no lock is held
// through the router's login check.
router.post('/:id/add', requireWrite, async (req, res) => {
  const row = siteOf.get(req)!;
  const alreadyAdded = { error: `${row.name} is already added as a device.`, code: 'already_added' };
  if (row.device_id !== null) return res.status(409).json(alreadyAdded);
  if (row.expired_at !== null) return res.status(409).json({ error: expiredStatus(row).reason, code: 'expired', state: 'expired' });
  const hub = (await getHub(row.hub_device_id))!;
  const peers = await onHub(hub, res, '', (c) => c.getWireGuardPeers());
  if (!peers) return;
  const status = siteStatus(row, peers);
  await noteFirstConnection(row, status, hub);
  if (status.state === 'changed') {
    return res.status(409).json({ error: `${hub.name}'s peer for ${row.name} has changed since it was added. ${status.reason}`, code: 'peer_changed', state: status.state });
  }
  if (status.state !== 'connected') {
    return res.status(409).json({
      error: status.state === 'missing'
        ? `${status.reason} Remove ${row.name} and connect it again.`
        : `${row.name} hasn't connected to ${hub.name} yet. Run the script on its router, then try again.`,
      code: 'not_connected', state: status.state,
    });
  }
  const chosen = row.site_id !== null
    ? await resolveSiteChoice(req.user ?? {}, { site_id: row.site_id })
    : { ok: true as const, named: false, siteId: null };
  if (!chosen.ok) return res.status(chosen.status).json({ error: chosen.error });
  const target = chosen.named ? { ok: true as const, siteId: chosen.siteId } : targetSite(req);
  if (!target.ok) return res.status(target.status).json({ error: target.error });
  const addCtx = {
    requestingUserRole: isSiteScoped(req.user) ? 'operator' : req.user?.role,
    presetCaller: presetCaller(req.user),
    siteId: target.siteId,
    allowedSites: writableSiteIds(req.user?.siteRoles),
  };
  // Only the API ports the script's firewall rule opens reach the site router (R6), as the form says.
  const typedPort = portGiven((req.body as Record<string, unknown> | undefined)?.api_port);
  if (typedPort !== null && !TUNNEL_API_PORTS.includes(typedPort)) {
    return res.status(400).json({ error: `API port ${typedPort} can't be used for the site router. ${TUNNEL_PORTS_REASON} Use 8728 or 8729, or leave it blank.` });
  }
  const presetId = (req.body as Record<string, unknown> | undefined)?.credential_preset_id;
  if (presetId !== undefined && presetId !== null) {
    // Read as Add Device reads it, with its access check: a preset it would refuse is left for it to refuse.
    const preset = await loadCredentialPreset(presetId as number, addCtx, target.siteId).catch(() => null);
    if (preset?.api_port != null && !TUNNEL_API_PORTS.includes(preset.api_port)) {
      return res.status(400).json({ error: `The preset's API port, ${preset.api_port}, can't be used for the site router. ${TUNNEL_PORTS_REASON} `
        + 'Enter the login here instead, with 8728, 8729 or a blank port.' });
    }
  }
  // Only a jump host the device's site may use, as Add Device allows.
  const jump = await findHubJumpHost(hub, target.siteId);
  if (!jump) {
    return res.status(409).json({
      error: `${hub.name} isn't a jump host for devices in this site yet. Turn on its SSH forwarding first, which also sets it up as one.`,
      code: 'hub_not_jump_host',
    });
  }

  // The device's site comes from the site's record (checked above) or the
  // site chosen, never the body, and its address and route are the tunnel's;
  // force_add is dropped so the router is checked through the hub before it
  // is saved. Everything else is Add Device's own input, checked as there
  // (merging into a device by its serial included, in sites this account may
  // write to). A site-scoped account adds it as an operator, as
  // POST /api/devices does: never as a fleet admin, whose role would keep a
  // saved SSH login at a new address and use any preset.
  const body = { ...(req.body ?? {}) } as Record<string, unknown>;
  for (const k of ['site_id', 'site_name', 'group_name', 'force_add']) delete body[k];
  body.ip_address = ipOf(row.tunnel_address);
  body.jump_host_id = jump.id;
  if (typeof body.name !== 'string' || !body.name.trim()) body.name = row.name;
  const started = await startAdding(row.id);
  if (!started.ok) {
    if (started.reason === 'gone') return res.status(404).json({ error: NOT_FOUND });
    if (started.reason === 'added') return res.status(409).json(alreadyAdded);
    return res.status(409).json({
      error: lateAdds.has(row.id)
        ? `${row.name} is still being checked from the last try; wait a minute and Add again.`
        : `${row.name} is already being added as a device. Wait for that to finish.`,
      code: 'already_adding',
    });
  }
  // The mark is cleared before answering, so a retry straight after the answer
  // isn't refused; after a timeout it is held until the add ends (undoLateAdd).
  let outcome: { status: number; body: Record<string, unknown>; linked?: true };
  let handedOff = false;
  try {
    const creating = createDeviceFromBody(body, pollerService, addCtx);
    // A site router whose firewall drops the hub can keep the login check
    // waiting for minutes, past what a proxy in front of MikroMan waits.
    const result = await withinAddTimeout(creating);
    const deviceId = result?.ok ? Number(result.body.id) : null;
    if (result === null) {
      undoLateAdd(creating, row, started.mark);
      handedOff = true;
      const secs = Math.max(1, Math.round(addLoginTimeout.ms / 1000));
      outcome = { status: 504, body: {
        error: `Couldn't log in to ${row.name} through ${hub.name} within ${secs} s. Check that the site router's firewall accepts API and SSH `
          + `from ${ipOf(row.hub_tunnel_address)} above its drop rules (the script places that rule), then try Add again.`,
        code: 'site_unreachable',
      } };
    } else if (deviceId === null) {
      outcome = { status: result.status, body: result.body };
    } else if (await linkDevice(row.id, deviceId, jump.id)) {
      outcome = { status: result.status, linked: true, body: { ...result.body, remote_site: publicRow({ ...row, device_id: deviceId, jump_host_id: jump.id }) } };
    } else if (result.status === 201) {
      // A device made here is taken back, as Delete on its page removes one.
      // The site may have been removed meanwhile: then say so, not "added".
      await removeDevice(deviceId);
      const still = await query<{ id: number }>(`SELECT id FROM remote_sites WHERE id = $1`, [row.id]);
      outcome = still.length ? { status: 409, body: alreadyAdded } : { status: 404, body: { error: NOT_FOUND } };
    } else {
      // One it was merged into stays as it was found.
      outcome = { status: 409, body: { error: `${result.body.name ?? 'That router'} is already another remote site's router, so it isn't ${row.name}'s.`, code: 'other_site_device' } };
    }
  } finally {
    if (!handedOff) await clearAddMark(row.id, started.mark);
  }
  if (!outcome.linked) return res.status(outcome.status).json(outcome.body);
  const warnings = unclaimed(await claimHubJumpHost(jump, hub.id, req.user), jump, hub);
  return res.status(outcome.status).json({ ...outcome.body, warnings });
});

/** The add's outcome, or null when it took longer than addLoginTimeout. */
async function withinAddTimeout<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), addLoginTimeout.ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Clear an add's mark. One left behind refuses retries (already_adding) until it lapses, so say why in the log. */
async function clearAddMark(id: number, mark: string): Promise<void> {
  await doneAdding(id, mark).catch((e) => {
    console.warn(`[remote-sites] clearing the add mark of site ${id} failed: ${logSafe(errText(e))}`);
  });
}

/**
 * An add given up on (504) that ends after all: a device it made then is
 * taken back, as one that couldn't be linked is, so a timed-out add leaves
 * nothing behind. One it was merged into stays as it was found, and so does
 * one a site has since been linked to. Its mark is held until then, so a
 * retry can't run alongside it (it lapses after five minutes all the same).
 */
function undoLateAdd(creating: Promise<CreateDeviceResult>, row: RemoteSiteRow, mark: string): void {
  lateAdds.set(row.id, mark);
  void creating.then(async (result) => {
    if (!result.ok || result.status !== 201) return;
    const deviceId = Number(result.body.id);
    const linked = await query<{ id: number }>(`SELECT id FROM remote_sites WHERE device_id = $1`, [deviceId]);
    if (linked.length) return;
    await removeDevice(deviceId);
    console.warn(`[remote-sites] the router of site ${row.id} answered after Add gave up; its device ${deviceId} was taken back`);
  }).catch((e) => {
    console.warn(`[remote-sites] a late add of site ${row.id} failed: ${logSafe(errText(e))}`);
  }).finally(async () => {
    if (lateAdds.get(row.id) === mark) lateAdds.delete(row.id);
    await clearAddMark(row.id, mark);
  });
}

// PUT /api/remote-sites/:id/subnets — the networks behind the site's router
// that the hub sends to it (#711), all of them: its peer's allowed addresses
// and a route to each, under Change Guard. Sent again unchanged, it puts back
// a route that has gone missing. A peer someone gave more networks by hand is
// set right by a list that has them too; any other change to it is left alone.
router.put('/:id/subnets', requireWrite, async (req, res) => {
  const row = siteOf.get(req)!;
  const lans = parseSiteSubnets((req.body as Record<string, unknown> | undefined)?.subnets);
  if (!lans.ok) return res.status(400).json({ error: lans.error });
  if (row.expired_at !== null) return res.status(409).json({ error: expiredStatus(row).reason, code: 'expired', state: 'expired' });
  const want = lans.subnets;
  const before = row.lan_subnets ?? [];
  const hub = (await getHub(row.hub_device_id))!;
  const read = await onHub(hub, res, '', async (c) => ({ state: await readHub(c), routes: await planSiteRoutes(c, row, want, hub.name) }));
  if (!read) return;
  /** Why the peer can't be written; null when it can, as it was added or with networks this list takes in. */
  const refused = (m: ReturnType<typeof matchPeer>): { error: string; code: string } | null => {
    if (m.state === 'missing') return { error: `${hub.name} has no peer for ${row.name} any more. Remove the site and connect it again.`, code: 'peer_missing' };
    if (m.state === 'ok') return null;
    if (!m.extra) return { error: `${hub.name}'s peer for ${row.name} has changed since it was added, so it is left alone. ${m.reason} Fix it on the hub first (Network Services → WireGuard).`, code: 'peer_changed' };
    const left = m.extra.filter((x) => !want.includes(x));
    return left.length ? { error: `${hub.name}'s peer for ${row.name} also allows ${left.join(', ')}, which someone added there. Add ${left.length === 1 ? 'it' : 'them'} here too, `
      + 'or take it off the peer on the hub first (Network Services → WireGuard).', code: 'peer_changed' } : null;
  };
  const m = matchPeer(row, read.state.peers);
  const no = refused(m);
  if (no) return res.status(409).json(no);
  const clash = await subnetRefusal(hub, read.state, row.wg_interface, row.hub_tunnel_address, want, row);
  if (clash) return res.status(409).json({ error: clash });
  if (!read.routes.ok) return res.status(409).json({ error: read.routes.error });
  const { plan } = read.routes;
  const next = { ...row, lan_subnets: want };
  const peer = (m as { peer: Record<string, string> }).peer;

  const removed = before.filter((s) => !want.includes(s));
  const cut = removed.length ? (await devicesBehindSites([row])).get(row.id)!.filter((d) => inSubnets(d.ip_address, removed)) : [];
  const warnings = cut.length ? [`${cut.length === 1 ? '1 device is' : `${cut.length} devices are`} reached at an address in ${removed.join(', ')}, and won't be any more.`] : [];

  const same = matchPeer(next, read.state.peers).state === 'ok' && !plan.add.length && !plan.remove.length && !plan.claim.length;
  if (same) {
    const stored = previewContext() ? { ok: true as const } : await storeSubnets(row, want);
    if (!stored.ok) return res.status(stored.status).json({ error: stored.error });
    return res.json({ message: `${hub.name} already sends ${want.length ? want.join(', ') : 'nothing more than its own address'} to ${row.name}.`, remote_site: publicRow(next), changed: false, warnings });
  }
  if (!await tunnelGate(hub, res, (t) => tunnelWriteRule(t, { peerId: peer['.id'] }))) return;
  /** The record as it was, once the hub is. */
  const putBack = async () => { await storeSubnets(row, before); };
  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.subnets', summary: want.length ? `Send ${want.join(', ')} to remote site ${row.name} from ${hub.name}` : `Stop sending subnets to remote site ${row.name} from ${hub.name}`,
      change: withRoutes({ kind: 'path-object.change', name: row.wg_interface, what: 'Changing a WireGuard peer' }, row.wg_interface, plan.add) },
    async (c) => {
      // Looked at again just before the write, as a removal does.
      const now = matchPeer(row, await c.getWireGuardPeers());
      const bad = refused(now) ?? (now.state !== 'missing' && now.peer['.id'] !== peer['.id']
        ? { error: `${hub.name}'s peer for ${row.name} was replaced meanwhile. Check the site's status, then try again.`, code: 'peer_changed' } : null);
      if (bad) throw new GuardedRefusal(409, bad);
      const again = await planSiteRoutes(c, row, want, hub.name);
      if (!again.ok) throw new GuardedRefusal(409, { error: again.error });
      const stored = await storeSubnets(row, want);
      if (!stored.ok) throw new GuardedRefusal(stored.status, { error: stored.error });
      try {
        await c.updateWireGuardPeer(peer['.id'], { 'allowed-address': siteAllowed(next).join(',') });
        await applySiteRoutes(c, row, again.plan);
      } catch (err) {
        // As it was, as far as the hub still answers; Change Guard has the rest.
        await c.updateWireGuardPeer(peer['.id'], { 'allowed-address': siteAllowed(row).join(',') }).catch(() => undefined);
        await planSiteRoutes(c, row, before, hub.name).then((p) => (p.ok ? applySiteRoutes(c, row, p.plan) : undefined)).catch(() => undefined);
        await putBack().catch(() => undefined);
        throw err;
      }
      return {
        message: want.length ? `${hub.name} now sends ${want.join(', ')} to ${row.name}.` : `${hub.name} sends only ${row.name}'s own address to it now.`,
        remote_site: publicRow(next), changed: true, warnings,
      };
    },
    undefined,
    {
      afterReverting: async ({ mayHaveFired }) => {
        if (mayHaveFired) return { message: `Change Guard may have put ${hub.name} back as it was. Check ${row.name}'s status, then set its subnets again.` };
        await putBack();
        return { message: `Change Guard is putting ${hub.name} back as it was, so ${row.name}'s subnets stay as they were.`, remote_site: publicRow(row), changed: false };
      },
    });
});

/** The NetFlow collector the devices are told to send to; null when none is set. */
async function netflowCollector(): Promise<{ address: string; port: number } | null> {
  const rows = await query<{ key: string; value: unknown }>(
    `SELECT key, value FROM app_settings WHERE key IN ('netflow_collector_address', 'netflow_collector_port')`);
  const of = (k: string) => rows.find((r) => r.key === k)?.value;
  const address = String(of('netflow_collector_address') ?? '').trim();
  return address ? { address, port: Number(of('netflow_collector_port')) || 2055 } : null;
}

// GET and PUT /api/remote-sites/:id/netflow { enabled } — whether the commands
// for the site's router also send the NetFlow collector through the tunnel
// (#711), and which collector that is. The choice is only kept, so the
// commands say the same each time they are shown: nothing is written to the
// hub, whose peer already takes the site's own addresses.
router.get('/:id/netflow', async (req, res) => {
  res.json({ enabled: siteOf.get(req)!.netflow_via_hub === true, collector: await netflowCollector() });
});
router.put('/:id/netflow', requireWrite, async (req, res) => {
  const enabled = (req.body as Record<string, unknown> | undefined)?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false.' });
  await query(`UPDATE remote_sites SET netflow_via_hub = $2 WHERE id = $1`, [siteOf.get(req)!.id, enabled]);
  return res.json({ enabled, collector: await netflowCollector() });
});

// PUT /api/remote-sites/:id { name } — rename the site (#756). The name is only
// kept here: the peer and routes on the hub are marked with the site's id, and
// the site's router never had it, so nothing is written to either. Its device
// keeps its own name.
router.put('/:id', requireWrite, async (req, res) => {
  const name = parseSiteName((req.body as Record<string, unknown> | undefined)?.name);
  if (!name) return res.status(400).json({ error: 'Name the site with 1 to 100 characters.' });
  const row = await queryOne<RemoteSiteRow>(`UPDATE remote_sites SET name = $2 WHERE id = $1 RETURNING *`, [siteOf.get(req)?.id ?? null, name]);
  if (!row) return res.status(404).json({ error: NOT_FOUND });
  return res.json({ remote_site: publicRow(row) });
});

// DELETE /api/remote-sites/:id — take the site's peer off the hub, under
// Change Guard, then, once that stands, remove its device and record. A peer
// that is no longer what was added is left alone, and the site stays, until
// someone looks.
router.delete('/:id', requireWrite, async (req, res) => {
  const row = siteOf.get(req)!;
  if (row.device_id !== null && (await devicesDenied(req.user!, [row.device_id], 'operator')).length) {
    return res.status(403).json({ error: `You need operator access to ${row.name}'s device to remove the site.` });
  }
  const hub = (await getHub(row.hub_device_id))!;
  // Its router would be left behind as a device of its own.
  const addedMeanwhile = { error: `${row.name}'s router is being added as a device. Wait for that to finish, then remove the site.`, code: 'being_added' };
  if (await beingAdded(row.id)) return res.status(409).json(addedMeanwhile);
  // Its peer was taken off the hub when it expired: only the record is left.
  if (row.expired_at !== null) {
    if (!await forgetRemoteSite(row)) return res.status(409).json(addedMeanwhile);
    return res.json({ message: `${row.name} is removed. Its peer was already taken off ${hub.name} when it expired.`, peer: 'expired', device_removed: row.device_id !== null });
  }
  const read = await onHub(hub, res, ` to remove the site's peer`, async (c) => ({ peers: await c.getWireGuardPeers(), routes: await siteRoutes(c, row.id) }));
  if (!read) return;
  const m = matchPeer(row, read.peers);
  const hadDevice = row.device_id !== null;
  const changed = (reason: string) => ({
    error: `${hub.name}'s peer for ${row.name} has changed since it was added, so it is left alone. ${reason} `
      + 'Remove or fix it on the hub (Network Services → WireGuard), then remove the site again.',
    code: 'peer_changed',
  });
  if (m.state === 'changed') return res.status(409).json(changed(m.reason));
  if (m.state === 'missing' && !read.routes.length) {
    if (!await forgetRemoteSite(row)) return res.status(409).json(addedMeanwhile);
    return res.json({ message: `${row.name} is removed. ${hub.name} had no peer for it any more.`, peer: 'missing', device_removed: hadDevice });
  }
  const peerId = m.state === 'ok' ? m.peer['.id'] : null;
  if (peerId !== null && !await tunnelGate(hub, res, (t) => tunnelWriteRule(t, { peerId }))) return;
  const withRoute = read.routes.length ? ' and the routes to its subnets are' : ' is';
  await withGuardedChange(hub.id, req, res,
    { kind: 'remote-site.remove', summary: `Remove remote site ${row.name} from ${hub.name}`,
      change: { kind: 'path-object.change', name: row.wg_interface, what: 'Removing a WireGuard peer' } },
    async (c) => {
      // Matched again just before it goes: the peer read above may have changed since.
      const now = matchPeer(row, await c.getWireGuardPeers());
      if (now.state === 'changed') throw new GuardedRefusal(409, changed(now.reason));
      if ((now.state === 'missing' ? null : now.peer['.id']) !== peerId) {
        throw new GuardedRefusal(409, {
          error: `${hub.name}'s peer for ${row.name} changed while it was being removed, so it is left alone. Check the site's status, then remove it again.`,
          code: 'peer_changed',
        });
      }
      await removeSiteRoutes(c, row.id);
      if (peerId === null) return { message: `${row.name} is removed. ${hub.name} had no peer for it any more; its routes are gone too.`, peer: 'missing', device_removed: hadDevice };
      await c.removeWireGuardPeer(peerId);
      return { message: `${row.name} is removed. Its peer${withRoute} gone from ${hub.name}.`, peer: 'removed', device_removed: hadDevice };
    },
    undefined,
    {
      // Once the outcome is known: the site is forgotten only when nothing can
      // bring its peer back, or a removed router could connect again unseen.
      commit: async ({ stands, reverting }) => {
        if (reverting) return undefined;
        if (!stands) {
          return { message: `${row.name}'s peer was taken off ${hub.name}, but Change Guard couldn't confirm that its undo is off, so the peer may come back. `
            + `The site is kept: check its status in a few minutes, then remove it again.`, peer: 'unknown', device_removed: false };
        }
        try {
          if (await forgetRemoteSite(row)) return undefined;
          return { message: `${row.name}'s peer is gone from ${hub.name}, but its router was added as a device meanwhile, so the site is kept. Remove it again to remove both.`, device_removed: false, follow_up_failed: true };
        } catch (err) {
          return { message: `${row.name}'s peer is gone from ${hub.name}, but the site couldn't be removed here (${errText(err)}). Remove it again.`, device_removed: false, follow_up_failed: true };
        }
      },
      // The peer comes back with the hub's configuration, so the site and its device stay.
      afterReverting: async ({ mayHaveFired }) => (mayHaveFired
        ? { message: `Change Guard may have put ${hub.name} back as it was, so ${row.name} is kept. Check its status, then remove it again.`, peer: 'unknown', device_removed: false }
        : { message: `Change Guard is putting ${hub.name} back as it was, so ${row.name}'s peer stays and the site is kept.`, peer: 'kept', device_removed: false }),
    });
});

export default router;
