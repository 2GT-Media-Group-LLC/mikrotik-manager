/**
 * Remote sites (#567): a router behind NAT that dials a hub over WireGuard.
 *
 * The manager adds a peer for the site on the hub (the site's public key, its
 * tunnel address and any networks behind it as the allowed addresses, a marker
 * comment), a route to each of those networks (#711), and keeps a record of
 * it here. The site's key pair is made in the browser and its
 * private key never reaches the manager. The hub then becomes the jump host
 * the site router is reached through, so nothing new listens on the internet.
 *
 * The hub's peer is found again by its public key, and only taken off the
 * hub while it is still exactly what was added: a peer someone changed is
 * left alone.
 */
import net from 'net';
import type { PoolClient } from 'pg';
import { query, queryOne, transaction } from '../config/database';
import { encrypt, decrypt } from '../utils/crypto';
import { allowedAddresses, nextFreeTunnelAddress, type TunnelPick } from '../utils/tunnelAddress';
import { rosDurationSeconds } from '../utils/rosDuration';
import { inSubnets, parseSiteSubnets, subnetConflict } from '../utils/siteSubnets';
import { wgInterface } from '../utils/wireguardSetup';
import { canManagePresetSite, presetCaller, type PresetCaller } from '../utils/presetAccess';
import { roleAtLeast, roleOnDevice } from '../utils/siteAccess';
import type { AuthPayload } from '../middleware/auth';
import type { DeviceCollector, DeviceRow } from './mikrotik/DeviceCollector';
import { removeDevice } from './deviceRemoval';
import { expiredReason } from '../utils/remoteSiteEnroll';
import { logSafe } from '../utils/logSafe';

type Row = Record<string, string>;

export interface RemoteSiteRow {
  id: number;
  name: string;
  hub_device_id: number;
  wg_interface: string;
  /** The site's address on the tunnel, with the subnet's prefix ("10.255.0.2/24"). */
  tunnel_address: string;
  /** The hub's address on the tunnel, with its prefix ("10.255.0.1/24"). */
  hub_tunnel_address: string;
  hub_endpoint: string | null;
  public_key: string;
  site_id: number | null;
  jump_host_id: number | null;
  device_id: number | null;
  created_by: string | null;
  created_at: string;
  /** When the hub was first seen to have the site's handshake; null until then. */
  first_connected_at: string | null;
  /** When its peer was taken off the hub because it never connected in time (S10); null while it may still. */
  expired_at: string | null;
  /** The minutes it was given before it expired. */
  expired_after_min: number | null;
  /** Why the expiry left its peer alone: peer_changed or management_tunnel; null otherwise. */
  expiry_refused: string | null;
  /** The commands for its router also send the NetFlow collector through the tunnel (#711). */
  netflow_via_hub: boolean;
  /** Failed tries at taking its peer off the hub once its time was up; 0 once it expires or connects. */
  expiry_attempts: number;
  /** When the expiry may try again after a failed try; null: as soon as it is due. */
  expiry_next_at: string | null;
  /** The networks behind its router that the hub routes to it (#711); empty: the router only. */
  lan_subnets: string[];
}

/** Failed tries after which a site's expiry is said to be failing. */
export const EXPIRY_FAILING_AFTER = 3;

/**
 * Why a site's expiry is failing, for the list and its status: its time is up,
 * but its peer couldn't be taken off the hub in EXPIRY_FAILING_AFTER tries or
 * more. Null otherwise, and for a site whose peer the expiry left alone
 * (expiry_refused): it isn't trying again then, only looking again hourly.
 */
export function expiryFailing(row: Pick<RemoteSiteRow, 'expiry_attempts' | 'expired_at' | 'first_connected_at' | 'device_id' | 'expiry_refused'>): string | null {
  if (row.expiry_attempts < EXPIRY_FAILING_AFTER || row.expired_at !== null || row.first_connected_at !== null || row.device_id !== null
    || row.expiry_refused !== null) return null;
  return `It didn't connect in time, but its peer couldn't be removed from the hub yet (${row.expiry_attempts} tries), so an old script could still connect. Trying again.`;
}

/** A hub as the routes need it: the device row with its login, which never leaves the server. */
export type HubDevice = DeviceRow & {
  site_id: number | null;
  ssh_private_key_encrypted?: string | null;
  ssh_key_passphrase_encrypted?: string | null;
};

/** The comment on the hub's peer for a site, which marks it as the manager's. */
export const peerComment = (id: number): string => `mtm-remote-site:${id}`;

/** RouterOS's own interface for Back To Home: not one for sites. */
const BACK_TO_HOME = 'back-to-home-vpn';

/** A WireGuard public key: 32 bytes of base64. */
const WG_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
export const isWireguardKey = (s: unknown): s is string => typeof s === 'string' && WG_KEY.test(s);

/** A handshake this recent means the site is connected; WireGuard renews it every two minutes while keepalives flow. */
export const CONNECTED_WITHIN_SEC = 180;

const ip = (cidr: string): string => cidr.split('/')[0];

// ─── Reading the hub ──────────────────────────────────────────────────────────

export interface HubState {
  interfaces: Row[];
  peers: Row[];
  addresses: Row[];
}

/** Keys the manager has no use for here and must never pass on. */
const strip = (r: Row): Row => {
  const { 'private-key': _p, 'preshared-key': _s, ...rest } = r;
  void _p; void _s;
  return rest;
};

/** The hub's WireGuard interfaces and peers, and its addresses; private keys left out. */
export async function readHub(c: DeviceCollector): Promise<HubState> {
  const [interfaces, peers, addresses] = await Promise.all([
    c.getWireGuardInterfaces(), c.getWireGuardPeers(), c.commandRunner().execute('/ip/address/print', { detail: '' }),
  ]);
  return {
    interfaces: interfaces.filter((i) => i.name !== BACK_TO_HOME).map(strip),
    peers: peers.map(strip),
    addresses,
  };
}

/** The hub's WireGuard peers, without their keys' secrets: what may be kept in the live cache. */
export async function readHubPeers(c: DeviceCollector): Promise<Row[]> {
  return (await c.getWireGuardPeers()).map(strip);
}

/** A RouterOS yes/no field that is on ("true" from the API, "yes" as printed). */
const isYes = (v: string | undefined) => v === 'true' || v === 'yes';

/** The addresses on an interface ("10.255.0.1/24"), IPv4 first. */
export function interfaceAddresses(state: Pick<HubState, 'addresses'>, iface: string): string[] {
  const on = state.addresses
    .filter((a) => !isYes(a.disabled) && (a.interface === iface || a['actual-interface'] === iface) && a.address)
    .map((a) => a.address);
  return [...on.filter((a) => !a.includes(':')), ...on.filter((a) => a.includes(':'))];
}

export interface HubInterfaceView {
  name: string;
  listen_port: number | null;
  public_key: string | null;
  running: boolean;
  disabled: boolean;
  /** The hub's addresses on it; a site gets the next free one in the subnet of the first IPv4 one. */
  addresses: string[];
  peers: number;
}

/** The hub's own IPv4 networks, any interface: a site's subnets can't overlap them (#711). */
export const hubNetworks = (state: Pick<HubState, 'addresses'>): string[] =>
  state.addresses.filter((a) => a.address && !isYes(a.disabled) && !a.address.includes(':')).map((a) => a.address);

/** What the "Connect remote site" form shows about a hub's interfaces. */
export function hubInterfaces(state: HubState): HubInterfaceView[] {
  return state.interfaces.filter((i) => i.name).map((i) => ({
    name: i.name,
    listen_port: i['listen-port'] ? Number(i['listen-port']) : null,
    public_key: i['public-key'] || null,
    running: isYes(i.running),
    disabled: isYes(i.disabled),
    addresses: interfaceAddresses(state, i.name),
    peers: state.peers.filter((p) => p.interface === i.name).length,
  }));
}

/**
 * Everything on the hub a new site's address must not overlap: its own
 * addresses (any interface, without their prefix) and what the interface's
 * peers allow.
 */
export function hubTaken(state: HubState, iface: string): string[] {
  return [
    ...state.addresses.filter((a) => a.address && !isYes(a.disabled)).map((a) => ip(a.address)),
    ...state.peers.filter((p) => p.interface === iface).flatMap((p) => allowedAddresses(p['allowed-address'])),
  ];
}

// ─── The hub's peer for a site ───────────────────────────────────────────────

export type PeerMatch =
  | { state: 'missing' }
  | {
    state: 'changed'; peer: Row; reason: string;
    /**
     * Only its allowed addresses differ, and the site's own is among them:
     * the networks it has that the site doesn't (#711), which someone may
     * have added by hand to reach what is behind the site.
     */
    extra?: string[];
  }
  | { state: 'ok'; peer: Row };

type PeerOf = Pick<RemoteSiteRow, 'id' | 'wg_interface' | 'tunnel_address' | 'public_key' | 'lan_subnets'>;

/** What the hub's peer for a site allows: its tunnel address, and the networks behind it. */
export const siteAllowed = (row: Pick<RemoteSiteRow, 'tunnel_address' | 'lan_subnets'>): string[] =>
  [`${ip(row.tunnel_address)}/32`, ...(row.lan_subnets ?? [])];

/** The hub's peer for a site, by public key, and whether it is still exactly what the manager added. */
export function matchPeer(row: PeerOf, peers: Row[]): PeerMatch {
  const peer = peers.find((p) => p['public-key'] === row.public_key);
  if (!peer) return { state: 'missing' };
  const want = siteAllowed(row);
  const allowed = allowedAddresses(peer['allowed-address']);
  if (peer.interface !== row.wg_interface) {
    return { state: 'changed', peer, reason: `The peer with this site's key is now on ${peer.interface || 'another interface'}, not ${row.wg_interface}.` };
  }
  // The comment first: a peer that isn't marked as the site's isn't offered to be set right.
  if ((peer.comment ?? '') !== peerComment(row.id)) {
    return { state: 'changed', peer, reason: `The peer's comment is now "${peer.comment ?? ''}", not "${peerComment(row.id)}".` };
  }
  if (allowed.length !== want.length || want.some((w) => !allowed.includes(w))) {
    return {
      state: 'changed', peer, reason: `The peer's allowed addresses are now ${allowed.join(', ') || 'empty'}, not ${want.join(', ')}.`,
      ...(allowed.includes(want[0]) ? { extra: allowed.filter((a) => !want.includes(a)) } : {}),
    };
  }
  return { state: 'ok', peer };
}

/** What to do about a peer someone changed: the manager won't touch it, so the hub's admin has to. */
export const FIX_PEER_FIRST = 'Fix or remove the peer on the hub first (Network Services → WireGuard).';
/** The same, when only the networks it allows differ: the site can take them (#711). */
export const SET_SUBNETS_FIRST = "Set the site's subnets to match (Remote Sites → Subnets), or put the peer back on the hub (Network Services → WireGuard).";

export interface SiteStatus {
  /**
   * `changed`: the hub has a peer with the site's key that is no longer what
   * was added, so the site can't be added or removed until it is fixed or
   * removed on the hub. `missing`: the hub has no such peer. `expired`: it
   * never connected in time, so the manager took its peer off the hub (S10).
   */
  state: 'waiting' | 'connected' | 'changed' | 'missing' | 'expired';
  reason: string | null;
  /** Seconds since the last handshake; null when there has been none. */
  last_handshake_sec: number | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
  /** Where the site called the hub from ("198.51.100.7:51820"); null before it has. */
  endpoint: string | null;
  /**
   * `changed` only by its allowed addresses, which can be set right from the
   * site's subnets (#711): the networks to suggest, those the site has and
   * those added on the hub by hand. Null otherwise.
   */
  suggested_subnets: string[] | null;
}

/** The subnets to offer for a peer changed only in its allowed addresses: null when what was added couldn't be a site's. */
function suggestedSubnets(row: Pick<RemoteSiteRow, 'lan_subnets'>, m: PeerMatch): string[] | null {
  if (m.state !== 'changed' || !m.extra) return null;
  const all = parseSiteSubnets([...(row.lan_subnets ?? []), ...m.extra]);
  return all.ok ? all.subnets : null;
}

const num = (v: string | undefined): number | null => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * Statuses read from a peer that reports a handshake (`last-handshake` set),
 * whether or not its age could be read (RouterOS 6 prints a long one as
 * "1w2d03:04:05"): handshakeSeen asks here, so a site that connected long ago
 * is never taken for one that never did.
 */
const sawHandshake = new WeakSet<SiteStatus>();

/** How the site's tunnel stands, from the hub's peers. */
export function siteStatus(row: PeerOf, peers: Row[]): SiteStatus {
  const m = matchPeer(row, peers);
  if (m.state !== 'ok') {
    const suggested = suggestedSubnets(row, m);
    return {
      state: m.state,
      reason: m.state === 'missing' ? "The hub has no peer with this site's key any more."
        : `${m.reason} ${suggested ? SET_SUBNETS_FIRST : FIX_PEER_FIRST}`,
      last_handshake_sec: null, rx_bytes: null, tx_bytes: null, endpoint: null, suggested_subnets: suggested,
    };
  }
  const p = m.peer;
  const handshake = rosDurationSeconds(p['last-handshake']);
  const addr = p['current-endpoint-address'] || '';
  const port = p['current-endpoint-port'] || '';
  const connected = handshake !== null && handshake < CONNECTED_WITHIN_SEC && !isYes(p.disabled);
  const status: SiteStatus = {
    state: connected ? 'connected' : 'waiting',
    reason: isYes(p.disabled) ? "The hub's peer for this site is disabled." : null,
    last_handshake_sec: handshake,
    rx_bytes: num(p.rx),
    tx_bytes: num(p.tx),
    endpoint: addr ? (port ? (addr.includes(':') ? `[${addr}]:${port}` : `${addr}:${port}`) : addr) : null,
    suggested_subnets: null,
  };
  if ((p['last-handshake'] ?? '').trim() !== '') sawHandshake.add(status);
  return status;
}

/** An expired site's status: its peer is gone, so the hub isn't read for it. */
export function expiredStatus(row: Pick<RemoteSiteRow, 'expired_after_min'>): SiteStatus {
  return { state: 'expired', reason: expiredReason(row.expired_after_min), last_handshake_sec: null, rx_bytes: null, tx_bytes: null, endpoint: null, suggested_subnets: null };
}

/**
 * Whether the hub has had a handshake from the site's peer as it was added:
 * once, ever, however long ago, is enough.
 */
export const handshakeSeen = (s: SiteStatus): boolean =>
  (s.state === 'connected' || s.state === 'waiting') && (s.last_handshake_sec !== null || sawHandshake.has(s));

/**
 * Record the first time the hub is seen to have the site's handshake (S11):
 * its first_connected_at, and an event on the hub, once (the update decides
 * which caller is first). A site that connected never expires. True when this
 * call recorded it.
 */
export async function recordFirstConnection(
  row: Pick<RemoteSiteRow, 'id' | 'name' | 'first_connected_at'>, status: SiteStatus, hub: Pick<HubDevice, 'id' | 'name'>,
): Promise<boolean> {
  if (row.first_connected_at !== null || !handshakeSeen(status)) return false;
  return transaction(async (client) => {
    const set = await client.query(
      `UPDATE remote_sites SET first_connected_at = NOW(), expiry_refused = NULL, expiry_attempts = 0, expiry_next_at = NULL
        WHERE id = $1 AND first_connected_at IS NULL AND expired_at IS NULL RETURNING id`, [row.id]);
    if (!set.rows.length) return false;
    await client.query(
      `INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'info', 'manager,remote-site', $2)`,
      [hub.id, `Remote site ${row.name} connected to ${hub.name}${status.endpoint ? ` from ${status.endpoint}` : ''}.`]);
    return true;
  });
}

/**
 * What a read of the site's status tells the expiry, for a read that must
 * still answer (a failure is logged, not thrown): its first connection
 * (recordFirstConnection), and that a peer the expiry left alone because it
 * had changed is as it was added again, so the expiry may take it off as soon
 * as it is due, without waiting for its hourly look.
 */
export async function noteFirstConnection(
  row: Pick<RemoteSiteRow, 'id' | 'name' | 'first_connected_at' | 'expiry_refused'>, status: SiteStatus, hub: Pick<HubDevice, 'id' | 'name'>,
): Promise<void> {
  try {
    await recordFirstConnection(row, status, hub);
    if (row.expiry_refused === 'peer_changed' && status.state === 'waiting') {
      await query(`UPDATE remote_sites SET expiry_refused = NULL, expiry_next_at = NULL WHERE id = $1 AND expiry_refused = 'peer_changed'`, [row.id]);
    }
  } catch (e) {
    console.warn(`[remote-sites] recording site ${row.id}'s status failed: ${logSafe((e as Error).message)}`);
  }
}

// ─── Records ──────────────────────────────────────────────────────────────────

export const getRemoteSite = (id: number) => queryOne<RemoteSiteRow>(`SELECT * FROM remote_sites WHERE id = $1`, [id]);

export const getHub = (id: number) => queryOne<HubDevice>(`SELECT * FROM devices WHERE id = $1`, [id]);

/** Every remote site with its hub's and device's names and sites. */
export function listRemoteSites() {
  return query<RemoteSiteRow & { hub_name: string; hub_site_id: number | null; device_name: string | null; device_site_id: number | null }>(
    `SELECT r.*, h.name AS hub_name, h.site_id AS hub_site_id, d.name AS device_name, d.site_id AS device_site_id
       FROM remote_sites r
       JOIN devices h ON h.id = r.hub_device_id
       LEFT JOIN devices d ON d.id = r.device_id
      ORDER BY r.name, r.id`);
}

/** The site-to-site tunnel (#626) an interface of the hub belongs to, or null. */
export async function siteToSiteTunnel(hubId: number, iface: string): Promise<string | null> {
  const rows = await query<{ name: string }>(
    `SELECT name FROM wireguard_tunnels WHERE $1 IN (a_device_id, b_device_id)`, [hubId]);
  return rows.find((r) => wgInterface(r.name) === iface)?.name ?? null;
}

export interface NewRemoteSite {
  name: string;
  hubDeviceId: number;
  wgInterface: string;
  /** The hub's address on the interface, with its prefix. */
  hubCidr: string;
  /** What the hub already uses (hubTaken). */
  taken: string[];
  publicKey: string;
  siteId: number | null;
  hubEndpoint: string | null;
  createdBy: string | null;
  subnets: string[];
}

/** Where a query runs: a transaction's client, or (anyQuery) any pooled connection. */
type Runner = Pick<PoolClient, 'query'>;
const anyQuery: Runner = { query: async (text: string, params?: unknown[]) => ({ rows: await query(text, params) }) } as unknown as Runner;

/** Why a key can't be a new site's: another site already has it. Null when it is free. */
export async function keyRefusal(publicKey: string, run: Runner = anyQuery): Promise<string | null> {
  const known = (await run.query<{ name: string }>(`SELECT name FROM remote_sites WHERE public_key = $1`, [publicKey])).rows[0];
  return known ? `This key is already used by the remote site ${known.name}. Make a new key for each site.` : null;
}

/**
 * The addresses the hub's other sites on an interface hold, without their
 * prefix: taken even when their peer is gone from the hub, until the site is
 * removed.
 */
export async function sitesAddresses(hubId: number, iface: string, run: Runner = anyQuery): Promise<string[]> {
  const rows = (await run.query<{ tunnel_address: string }>(
    `SELECT tunnel_address FROM remote_sites WHERE hub_device_id = $1 AND wg_interface = $2`, [hubId, iface])).rows;
  return rows.map((r) => ip(r.tunnel_address));
}

/**
 * Pick the site's address and keep it, in one step: under a lock on the hub,
 * the addresses of the hub's other sites are read and the next free one is
 * stored, so two sites added at once never get the same one. In a preview
 * (Review changes) the transaction is undone. The route checks the same
 * before Change Guard starts; this is the backstop for a request that got in
 * between.
 */
export async function reserveRemoteSite(s: NewRemoteSite): Promise<{ ok: true; row: RemoteSiteRow; pick: Extract<TunnelPick, { ok: true }> } | { ok: false; status: number; error: string }> {
  try {
    return await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('remote-sites:hub:' || $1::text))`, [s.hubDeviceId]);
      const held = await keyRefusal(s.publicKey, client);
      if (held) return { ok: false as const, status: 409, error: held };
      const pick = nextFreeTunnelAddress(s.hubCidr, [...s.taken, ...await sitesAddresses(s.hubDeviceId, s.wgInterface, client)]);
      if (!pick.ok) return pick;
      const taken = await subnetsTaken(s.hubDeviceId, null, s.subnets, client);
      if (taken) return { ok: false as const, status: 409, error: taken };
      const row = (await client.query<RemoteSiteRow>(
        `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, hub_endpoint, public_key, site_id, created_by, lan_subnets)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[]) RETURNING *`,
        [s.name, s.hubDeviceId, s.wgInterface, pick.cidr, s.hubCidr.trim(), s.hubEndpoint, s.publicKey, s.siteId, s.createdBy, s.subnets])).rows[0];
      return { ok: true as const, row, pick };
    });
  } catch (err) {
    // The same key sent twice at once: the second insert loses.
    if ((err as { code?: string }).code === '23505') {
      return { ok: false, status: 409, error: 'This key or tunnel address was just taken by another remote site. Make a new key and try again.' };
    }
    throw err;
  }
}

/** Forget a site that never got its peer (the write to the hub failed or was refused). */
export async function dropReservation(id: number): Promise<void> {
  await query(`DELETE FROM remote_sites WHERE id = $1 AND device_id IS NULL`, [id]);
}

/**
 * Remove a site's record and its device, together; the device as Delete on its
 * page removes one. False, removing nothing, when the site has another device
 * by now than the one the caller checked: deleting only the record would leave
 * that device behind, on an address the next site is given.
 */
export async function forgetRemoteSite(row: Pick<RemoteSiteRow, 'id' | 'device_id'>): Promise<boolean> {
  return transaction(async (client) => {
    const now = (await client.query<{ device_id: number | null }>(`SELECT device_id FROM remote_sites WHERE id = $1 FOR UPDATE`, [row.id])).rows[0];
    if (now && now.device_id !== null && now.device_id !== row.device_id) return false;
    await client.query(`DELETE FROM remote_sites WHERE id = $1`, [row.id]);
    if (row.device_id !== null) await removeDevice(row.device_id, client);
    return true;
  });
}

/** Whether a request is adding the site's router as a device right now. */
export async function beingAdded(id: number): Promise<boolean> {
  return !!await queryOne(`SELECT 1 FROM remote_sites WHERE id = $1 AND device_id IS NULL AND adding_since >= now() - ${ADDING_LAPSES}`, [id]);
}

/** How long a request may take to add a site's router before another may start: well past any login check. */
const ADDING_LAPSES = `interval '5 minutes'`;

/**
 * Start adding a site's router as a device: marks the site (adding_since) in
 * one statement, holding no lock while the router's login is checked, so a
 * second request is refused meanwhile. The mark to pass to doneAdding, or why
 * it can't start: gone, already added, or another request adding it (a mark
 * older than five minutes, left by a crash, is taken over).
 */
export async function startAdding(id: number): Promise<{ ok: true; mark: string } | { ok: false; reason: 'gone' | 'added' | 'adding' }> {
  const started = await queryOne<{ mark: string }>(
    `UPDATE remote_sites SET adding_since = clock_timestamp()
      WHERE id = $1 AND device_id IS NULL AND (adding_since IS NULL OR adding_since < now() - ${ADDING_LAPSES})
      RETURNING adding_since::text AS mark`, [id]);
  if (started) return { ok: true, mark: started.mark };
  const row = await queryOne<{ device_id: number | null }>(`SELECT device_id FROM remote_sites WHERE id = $1`, [id]);
  return { ok: false, reason: !row ? 'gone' : row.device_id !== null ? 'added' : 'adding' };
}

/** Clear the mark startAdding made, unless another request has since taken it over. */
export async function doneAdding(id: number, mark: string): Promise<void> {
  await query(`UPDATE remote_sites SET adding_since = NULL WHERE id = $1 AND adding_since = $2::timestamptz`, [id, mark]);
}

/**
 * Record the device a site router was added as, and the jump host it is
 * reached through. False when the site already has a device, or that device
 * is already another site's.
 */
export async function linkDevice(id: number, deviceId: number, jumpHostId: number, run: Runner = anyQuery): Promise<boolean> {
  const rows = (await run.query<{ id: number }>(
    `UPDATE remote_sites SET device_id = $2, jump_host_id = $3
      WHERE id = $1 AND device_id IS NULL AND NOT EXISTS (SELECT 1 FROM remote_sites o WHERE o.device_id = $2 AND o.id <> $1)
      RETURNING id`, [id, deviceId, jumpHostId])).rows;
  return rows.length > 0;
}

/**
 * Link a site to its router when it was added some other way (#711): with Add
 * Device or Discover, at an address on its own network, through the hub. The
 * device that holds the site's tunnel address, reached through the hub's jump
 * host, is the one that dialed, once it shows the site's WireGuard key: any
 * device can put an address on itself, and one that took a new site's was
 * linked as its router. A site being added now is left to that. Returns the
 * sites it linked.
 */
export async function linkAddedRouters(holdsKey: (deviceId: number, publicKey: string) => Promise<boolean> = deviceHoldsKey): Promise<number[]> {
  const found = await query<{ id: number; device_id: number; jump_host_id: number; public_key: string }>(
    `SELECT r.id, d.id AS device_id, d.jump_host_id, r.public_key
       FROM remote_sites r
       JOIN jump_hosts j ON j.device_id = r.hub_device_id OR j.id = r.jump_host_id
       JOIN devices d ON d.jump_host_id = j.id AND d.id <> r.hub_device_id
      WHERE r.device_id IS NULL AND r.expired_at IS NULL AND r.first_connected_at IS NOT NULL
        AND (r.adding_since IS NULL OR r.adding_since < now() - ${ADDING_LAPSES})
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.ip_addresses_jsonb) = 'array' THEN d.ip_addresses_jsonb ELSE '[]'::jsonb END) a
                     WHERE split_part(a->>'address', '/', 1) = split_part(r.tunnel_address, '/', 1))
        AND NOT EXISTS (SELECT 1 FROM remote_sites o WHERE o.device_id = d.id)
      ORDER BY r.id, d.id`);
  const linked: number[] = [];
  await Promise.all(found.map(async (f) => {
    if (await holdsKey(f.device_id, f.public_key) && await linkDevice(f.id, f.device_id, f.jump_host_id)) linked.push(f.id);
  }));
  return linked.sort((a, b) => a - b);
}

/** Devices that didn't show the key, or didn't answer, and when to ask again: the list asks at every refresh. */
const askedForKey = new Map<string, number>();
const ASK_AGAIN_MS = 5 * 60_000;

/** Whether one of the device's own WireGuard interfaces has this public key, read from the device. */
async function deviceHoldsKey(deviceId: number, publicKey: string): Promise<boolean> {
  const k = `${deviceId}:${publicKey}`;
  if ((askedForKey.get(k) ?? 0) > Date.now()) return false;
  const d = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1 AND NOT ssh_only`, [deviceId]);
  if (!d) return false;
  // Loaded here: DeviceCollector imports much of the manager, this file too.
  const { DeviceCollector: Collector } = await import('./mikrotik/DeviceCollector');
  const c = new Collector(d, { connectTimeoutMs: 5_000, readTimeoutMs: 5_000 });
  try {
    await c.connect();
    if ((await c.getWireGuardInterfaces()).some((i) => i['public-key'] === publicKey)) { askedForKey.delete(k); return true; }
  } catch (err) {
    console.warn(`[remote-sites] couldn't ask ${logSafe(d.name)} for its WireGuard key: ${logSafe((err as Error).message)}`);
  } finally {
    c.disconnect();
  }
  if (askedForKey.size > 1000) askedForKey.clear();
  askedForKey.set(k, Date.now() + ASK_AGAIN_MS);
  return false;
}

// ─── The networks behind a site (#711) ───────────────────────────────────────

/** The hub's other sites and the networks behind them; one that expired has nothing on the hub. */
async function otherSubnets(hubId: number, except: number | null, run: Runner): Promise<{ name: string; subnets: string[] }[]> {
  const rows = (await run.query<{ name: string; lan_subnets: string[] }>(
    `SELECT name, lan_subnets FROM remote_sites
      WHERE hub_device_id = $1 AND id <> COALESCE($2::int, 0) AND expired_at IS NULL AND lan_subnets <> '{}' ORDER BY id`, [hubId, except])).rows;
  return rows.map((r) => ({ name: r.name, subnets: r.lan_subnets }));
}

/** Why another site already has one of these subnets; null when none does. */
async function subnetsTaken(hubId: number, except: number | null, subnets: string[], run: Runner): Promise<string | null> {
  if (!subnets.length) return null;
  const hub = (await run.query<{ name: string }>(`SELECT name FROM devices WHERE id = $1`, [hubId])).rows[0];
  return subnetConflict(subnets, { hubName: hub?.name ?? 'The hub', hubNetworks: [], peers: [], tunnel: '', sites: await otherSubnets(hubId, except, run) });
}

/**
 * Why the hub can't send these networks to a site: they overlap its own, the
 * tunnel's, another site's or another peer's. Null when it can. `site` is the
 * site they are for, null for a new one.
 */
export async function subnetRefusal(
  hub: Pick<HubDevice, 'id' | 'name'>, state: HubState, iface: string, hubCidr: string, subnets: string[], site: Pick<RemoteSiteRow, 'id' | 'public_key'> | null,
): Promise<string | null> {
  if (!subnets.length) return null;
  // Everyone else's peers on the interface. One that allows everything loses to a narrower one, so it takes nothing.
  const peers = state.peers.filter((p) => p.interface === iface && p['public-key'] !== site?.public_key)
    .flatMap((p) => allowedAddresses(p['allowed-address']).filter((a) => a !== '0.0.0.0/0')
      .map((allowed) => ({ allowed, name: p.comment || p.name || p['public-key'] })));
  return subnetConflict(subnets, {
    hubName: hub.name, hubNetworks: hubNetworks(state), peers, sites: await otherSubnets(hub.id, site?.id ?? null, anyQuery), tunnel: hubCidr,
  });
}

/** Store a site's subnets, under the hub's lock so two sites never get the same one. */
export async function storeSubnets(row: Pick<RemoteSiteRow, 'id' | 'hub_device_id'>, subnets: string[]): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  return transaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('remote-sites:hub:' || $1::text))`, [row.hub_device_id]);
    const taken = await subnetsTaken(row.hub_device_id, row.id, subnets, client);
    if (taken) return { ok: false as const, status: 409, error: taken };
    const set = await client.query(`UPDATE remote_sites SET lan_subnets = $2::text[] WHERE id = $1 AND expired_at IS NULL RETURNING id`, [row.id, subnets]);
    return set.rows.length ? { ok: true as const } : { ok: false as const, status: 409, error: 'The site was removed or expired meanwhile.' };
  });
}

const isStatic = (r: Row) => !isYes(r.dynamic) && !isYes(r.connect);

/** The routes on the hub that are a site's: static, and marked with its comment. */
export async function siteRoutes(c: DeviceCollector, id: number): Promise<Row[]> {
  return (await c.findRoutes('comment', peerComment(id))).filter((r) => isStatic(r) && r.comment === peerComment(id));
}

export interface RoutePlan { add: string[]; remove: Row[]; claim: Row[] }

/**
 * What the site's routes on the hub need: `add` those missing, `remove` those
 * no longer wanted, and `claim` (mark as the site's) ones someone made by
 * hand to the same network by the same tunnel, with no comment of their own.
 * One with a comment is used as it is. A network the hub already sends
 * somewhere else is refused.
 */
export async function planSiteRoutes(
  c: DeviceCollector, row: Pick<RemoteSiteRow, 'id' | 'wg_interface'>, subnets: string[], hubName: string,
): Promise<{ ok: true; plan: RoutePlan } | { ok: false; error: string }> {
  const mine = await siteRoutes(c, row.id);
  const inMain = (r: Row) => !r['routing-table'] || r['routing-table'] === 'main';
  const good = (r: Row) => r.gateway === row.wg_interface && !isYes(r.disabled) && inMain(r);
  const plan: RoutePlan = { add: [], remove: mine.filter((r) => !good(r) || !subnets.includes(r['dst-address'])), claim: [] };
  for (const dst of subnets) {
    if (mine.some((r) => good(r) && r['dst-address'] === dst)) continue;
    const there = (await c.findRoutes('dst-address', dst)).filter((r) => r['dst-address'] === dst && inMain(r) && !isYes(r.disabled) && r.comment !== peerComment(row.id));
    const other = there.find((r) => r.gateway !== row.wg_interface);
    if (other) return { ok: false, error: `${hubName} already has a route to ${dst}, by ${other.gateway || 'another interface'}. Remove it there first if ${dst} is behind this site.` };
    const same = there.find(isStatic);
    if (!same) plan.add.push(dst);
    else if (!same.comment) plan.claim.push(same);
  }
  return { ok: true, plan };
}

/** Make the routes as planned: first what goes, then what comes. */
export async function applySiteRoutes(c: DeviceCollector, row: Pick<RemoteSiteRow, 'id' | 'wg_interface' | 'hub_tunnel_address'>, plan: RoutePlan): Promise<void> {
  for (const r of plan.remove) await c.removeRoute(r['.id']);
  for (const r of plan.claim) await c.setRouteComment(r['.id'], peerComment(row.id));
  for (const dst of plan.add) {
    await c.addRemoteSiteRoute({ dst, iface: row.wg_interface, prefSrc: ip(row.hub_tunnel_address), comment: peerComment(row.id) });
  }
}

/** Take every route of a site off the hub: how many there were. */
export async function removeSiteRoutes(c: DeviceCollector, id: number): Promise<number> {
  const mine = await siteRoutes(c, id);
  for (const r of mine) await c.removeRoute(r['.id']);
  return mine.length;
}

/**
 * The devices reached through a site: those using its hub's jump host whose
 * address is in one of its networks. Its own router isn't one.
 */
export async function devicesBehindSites(rows: Pick<RemoteSiteRow, 'id' | 'hub_device_id' | 'jump_host_id' | 'device_id' | 'lan_subnets'>[]): Promise<Map<number, { id: number; name: string; ip_address: string; site_id: number | null }[]>> {
  const out = new Map<number, { id: number; name: string; ip_address: string; site_id: number | null }[]>();
  const withLans = rows.filter((r) => r.lan_subnets?.length);
  if (!withLans.length) return out;
  const devices = await query<{ id: number; name: string; ip_address: string; site_id: number | null; jump_host_id: number; jump_device: number | null }>(
    `SELECT d.id, d.name, d.ip_address, d.site_id, d.jump_host_id, j.device_id AS jump_device
       FROM devices d JOIN jump_hosts j ON j.id = d.jump_host_id
      WHERE j.id = ANY($1::int[]) OR j.device_id = ANY($2::int[]) ORDER BY d.id`,
    [withLans.map((r) => r.jump_host_id).filter((n) => n !== null), withLans.map((r) => r.hub_device_id)]);
  for (const r of withLans) {
    out.set(r.id, devices.filter((d) => d.id !== r.device_id && (d.jump_host_id === r.jump_host_id || d.jump_device === r.hub_device_id)
      && inSubnets(d.ip_address, r.lan_subnets)).map(({ id, name, ip_address, site_id }) => ({ id, name, ip_address, site_id })));
  }
  return out;
}

// ─── The hub as a jump host ───────────────────────────────────────────────────

export interface HubJumpHost {
  id: number;
  name: string;
  site_id: number | null;
  /** The router it names as the one it is; null when none. */
  device_id: number | null;
}

/**
 * The hub's jump host for devices in a site, for each hub and its site: one
 * that names the hub as its router, else one at its address; and, as
 * chooseJumpHost lets a device use one, fleet-wide or that site's (no site
 * meaning the default one). A hub with none is left out. The one rule for
 * every place that looks: the hub list, turning on forwarding, adding a
 * site's router, and making one. One query, however many hubs.
 */
async function hubJumpHostsFor(run: Runner, hubs: { hub: Pick<HubDevice, 'id' | 'ip_address'>; siteId: number | null }[]): Promise<Map<number, HubJumpHost>> {
  if (!hubs.length) return new Map();
  const rows = (await run.query<HubJumpHost & { hub_id: number }>(
    `SELECT DISTINCT ON (h.id) h.id AS hub_id, j.id, j.name, j.site_id, j.device_id
       FROM unnest($1::int[], $2::text[], $3::int[]) AS h(id, ip, site_id)
       JOIN jump_hosts j ON (j.device_id = h.id OR lower(j.host) = lower(h.ip))
        AND (j.site_id IS NULL OR j.site_id = COALESCE(h.site_id, (SELECT id FROM sites ORDER BY is_default DESC, id LIMIT 1)))
      ORDER BY h.id, (j.device_id = h.id) DESC NULLS LAST, j.id`,
    [hubs.map((h) => h.hub.id), hubs.map((h) => h.hub.ip_address), hubs.map((h) => h.siteId)])).rows;
  return new Map(rows.map(({ hub_id, ...j }) => [hub_id, j]));
}

/** The hub's jump host that devices in `siteId` may use, or null (hubJumpHostsFor). */
async function hubJumpHostFor(run: Runner, hub: Pick<HubDevice, 'id' | 'ip_address'>, siteId: number | null): Promise<HubJumpHost | null> {
  return (await hubJumpHostsFor(run, [{ hub, siteId }])).get(hub.id) ?? null;
}

/** The hub's jump host that devices in `siteId` may use, or null (hubJumpHostsFor). */
export function findHubJumpHost(hub: Pick<HubDevice, 'id' | 'ip_address'>, siteId: number | null): Promise<HubJumpHost | null> {
  return hubJumpHostFor(anyQuery, hub, siteId);
}

/** Jump hosts per hub, for the hub list: each one its own site's devices may use. */
export function hubJumpHosts(hubs: Pick<HubDevice, 'id' | 'ip_address' | 'site_id'>[]): Promise<Map<number, HubJumpHost>> {
  return hubJumpHostsFor(anyQuery, hubs.map((h) => ({ hub: h, siteId: h.site_id })));
}

/**
 * Whether this account may make a jump host name a router as the one it is,
 * by the jump host API's rule (routes/jumpHosts.ts): it manages the jump
 * host's site (canManagePresetSite) and is an operator or more on the router.
 */
async function mayNameRouter(user: AuthPayload | undefined, jump: Pick<HubJumpHost, 'site_id'>, routerId: number): Promise<boolean> {
  if (!user || !canManagePresetSite(presetCaller(user), jump.site_id)) return false;
  return roleAtLeast(await roleOnDevice(user, routerId), 'operator');
}

/**
 * Making a jump host name the hub: `claimed` (it does), `other_router` (it
 * names another router, left so), or `not_allowed` (it names none, and this
 * account may not set it: `ask` says who may).
 */
export type HubClaim = { state: 'claimed' } | { state: 'other_router' } | { state: 'not_allowed'; ask: string };

/**
 * Make a jump host found at the hub's address name the hub as its router, so
 * devices reached through it go up to the hub for alerts (T1), when `user`
 * may, by the jump host API's rule. One that names another router is left
 * alone.
 */
export async function claimHubJumpHost(jump: HubJumpHost, hubId: number, user: AuthPayload | undefined): Promise<HubClaim> {
  if (jump.device_id === hubId) return { state: 'claimed' };
  if (jump.device_id !== null) return { state: 'other_router' };
  if (!await mayNameRouter(user, jump, hubId)) {
    const site = jump.site_id === null ? null : await queryOne<{ name: string }>(`SELECT name FROM sites WHERE id = $1`, [jump.site_id]);
    return { state: 'not_allowed', ask: jump.site_id === null ? 'a fleet admin' : `an admin of site ${site?.name ?? jump.site_id}` };
  }
  const rows = await query<{ device_id: number }>(
    `UPDATE jump_hosts SET device_id = $2, updated_at = NOW() WHERE id = $1 AND device_id IS NULL RETURNING device_id`, [jump.id, hubId]);
  if (rows.length) return { state: 'claimed' };
  // Named meanwhile: by this request's twin, or someone else.
  const now = await queryOne<{ device_id: number | null }>(`SELECT device_id FROM jump_hosts WHERE id = $1`, [jump.id]);
  return now?.device_id === hubId ? { state: 'claimed' } : { state: 'other_router' };
}

/**
 * Where a jump host made from the hub belongs, or why this account can't make
 * one. Jump hosts are managed like credential presets: a fleet admin makes a
 * fleet-wide one, so sites anywhere can use it; a site admin makes one for the
 * hub's site.
 */
export function newJumpHostSite(caller: PresetCaller, hub: Pick<HubDevice, 'site_id' | 'name'>): { ok: true; siteId: number | null } | { ok: false; error: string } {
  const siteId = caller.fleetAdmin ? null : hub.site_id;
  if (!canManagePresetSite(caller, siteId)) {
    return {
      ok: false,
      error: `${hub.name} has no jump host yet, and only an admin of its site can make one. Ask one to turn on forwarding here, `
        + 'or add a jump host for it under Settings → Jump hosts.',
    };
  }
  return { ok: true, siteId };
}

/**
 * Make the hub's jump host, in `siteId` (null: fleet-wide), from the hub's own
 * login, so it logs in where that login was saved for, unless one the hub's
 * own site's devices may use was made meanwhile (the rule the route looked
 * with: a fleet admin's lookup never lands on another site's). Returns its
 * id and name, never the login; `created` only when this call made it, and
 * `pinned` whether its SSH host key was pinned.
 */
export async function createHubJumpHost(hub: HubDevice, siteId: number | null): Promise<HubJumpHost & { created: boolean; pinned: boolean }> {
  // The jump host's SSH host key is the one pinned for the hub, whenever there
  // is one, even while the hub shows a different key (seen_fingerprint): that
  // key is the suspect one, and the hub's login must never be sent to it. With
  // no pin at all it trusts the first key it is shown, as any new jump host
  // does, and the route says so.
  const pin = await queryOne<{ fingerprint: string | null }>(
    `SELECT fingerprint FROM device_identity_pins WHERE device_id = $1 AND kind = 'ssh-host'`, [hub.id]);
  const pinned = pin?.fingerprint?.toLowerCase() ?? '';
  const fingerprint = /^[0-9a-f]{64}$/.test(pinned) ? pinned : null;
  const username = hub.ssh_username || hub.api_username;
  const reencrypt = (v: string | null | undefined) => (v ? encrypt(decrypt(v)) : null);
  const key = reencrypt(hub.ssh_private_key_encrypted);
  const password = key ? null : reencrypt(hub.ssh_password_encrypted || hub.api_password_encrypted);
  const base = `${hub.name}`.slice(0, 80);
  return transaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('remote-sites:jump:' || $1::text))`, [hub.id]);
    const again = await hubJumpHostFor(client, hub, hub.site_id);
    if (again) return { ...again, created: false, pinned: fingerprint !== null };
    let name = `${base} (hub)`;
    const clash = await client.query(`SELECT 1 FROM jump_hosts WHERE name = $1 AND COALESCE(site_id, 0) = COALESCE($2::integer, 0)`, [name, siteId]);
    if (clash.rows.length) name = `${base} (hub ${hub.id})`;
    const row = (await client.query<HubJumpHost>(
      `INSERT INTO jump_hosts (name, site_id, host, port, username, password_encrypted, private_key_encrypted,
                               passphrase_encrypted, host_key_fingerprint, notes, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, name, site_id, device_id`,
      [name, siteId, hub.ip_address, hub.ssh_port || 22, username, password, key,
        key ? reencrypt(hub.ssh_key_passphrase_encrypted) : null,
        fingerprint, 'Made for remote sites (#567): logs in with the router\'s own login.', hub.id])).rows[0];
    return { ...row, created: true, pinned: fingerprint !== null };
  });
}

// ─── SSH forwarding on the hub ───────────────────────────────────────────────

/**
 * What /ip ssh forwarding-enabled must become for the hub to forward the
 * manager's connections: null when it already does. RouterOS 7 takes
 * no/local/remote/both, RouterOS 6 a yes or no; remote forwarding already on
 * is kept.
 */
export function forwardingChange(current: string | undefined): string | null {
  switch (current) {
    case 'local': case 'both': case 'true': case 'yes': return null;
    case 'remote': return 'both';
    case 'false': return 'yes';
    default: return 'local';
  }
}

// ─── Input ───────────────────────────────────────────────────────────────────

const CONTROL = /[\x00-\x1f\x7f]/; // eslint-disable-line no-control-regex

/** A hub endpoint as typed: a host name or an IP address, no port. Null when it isn't one. */
export function parseEndpoint(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > 253 || CONTROL.test(s)) return null;
  if (net.isIP(s)) return s;
  const labels = s.replace(/\.$/, '').split('.');
  const ok = labels.every((l) => l.length >= 1 && l.length <= 63 && /^[A-Za-z0-9-]+$/.test(l) && !l.startsWith('-') && !l.endsWith('-'));
  return ok && !/^\d+$/.test(labels[labels.length - 1]) ? s.replace(/\.$/, '') : null;
}

/** A site name: 1 to 100 characters, no control characters. Null when it isn't one. */
export function parseSiteName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s && s.length <= 100 && !CONTROL.test(s) ? s : null;
}

/** An address the internet can't reach the hub at: a site would dial it in vain. */
export function privateEndpoint(addr: string): boolean {
  const family = net.isIP(addr);
  if (family === 4) {
    const [a, b] = addr.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  if (family === 6) return /^(fc|fd|fe80)/i.test(addr) || addr === '::1';
  return false;
}
