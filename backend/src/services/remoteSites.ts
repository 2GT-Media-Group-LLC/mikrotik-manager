/**
 * Remote sites (#567): a router behind NAT that dials a hub over WireGuard.
 *
 * The manager adds a peer for the site on the hub (the site's public key, its
 * tunnel address as the only allowed address, a marker comment) and keeps a
 * record of it here. The site's key pair is made in the browser and its
 * private key never reaches the manager. The hub then becomes the jump host
 * the site router is reached through, so nothing new listens on the internet.
 *
 * The hub's peer is found again by its public key, and only taken off the
 * hub while it is still exactly what was added: a peer someone changed is
 * left alone.
 */
import net from 'net';
import { query, queryOne, transaction } from '../config/database';
import { encrypt, decrypt } from '../utils/crypto';
import { allowedAddresses, nextFreeTunnelAddress, type TunnelPick } from '../utils/tunnelAddress';
import { rosDurationSeconds } from '../utils/rosDuration';
import { wgInterface } from '../utils/wireguardSetup';
import { canManagePresetSite, type PresetCaller } from '../utils/presetAccess';
import type { DeviceCollector, DeviceRow } from './mikrotik/DeviceCollector';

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

const off = (v: string | undefined) => v === 'true' || v === 'yes';

/** The addresses on an interface ("10.255.0.1/24"), IPv4 first. */
export function interfaceAddresses(state: Pick<HubState, 'addresses'>, iface: string): string[] {
  const on = state.addresses
    .filter((a) => !off(a.disabled) && (a.interface === iface || a['actual-interface'] === iface) && a.address)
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

/** What the "Connect remote site" form shows about a hub's interfaces. */
export function hubInterfaces(state: HubState): HubInterfaceView[] {
  return state.interfaces.filter((i) => i.name).map((i) => ({
    name: i.name,
    listen_port: i['listen-port'] ? Number(i['listen-port']) : null,
    public_key: i['public-key'] || null,
    running: i.running === 'true',
    disabled: off(i.disabled),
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
    ...state.addresses.filter((a) => a.address && !off(a.disabled)).map((a) => ip(a.address)),
    ...state.peers.filter((p) => p.interface === iface).flatMap((p) => allowedAddresses(p['allowed-address'])),
  ];
}

// ─── The hub's peer for a site ───────────────────────────────────────────────

export type PeerMatch =
  | { state: 'missing' }
  | { state: 'changed'; peer: Row; reason: string }
  | { state: 'ok'; peer: Row };

/** The hub's peer for a site, by public key, and whether it is still exactly what the manager added. */
export function matchPeer(row: Pick<RemoteSiteRow, 'id' | 'wg_interface' | 'tunnel_address' | 'public_key'>, peers: Row[]): PeerMatch {
  const peer = peers.find((p) => p['public-key'] === row.public_key);
  if (!peer) return { state: 'missing' };
  const want = `${ip(row.tunnel_address)}/32`;
  const allowed = allowedAddresses(peer['allowed-address']);
  if (peer.interface !== row.wg_interface) {
    return { state: 'changed', peer, reason: `The peer with this site's key is now on ${peer.interface || 'another interface'}, not ${row.wg_interface}.` };
  }
  if (allowed.length !== 1 || allowed[0] !== want) {
    return { state: 'changed', peer, reason: `The peer's allowed addresses are now ${allowed.join(', ') || 'empty'}, not ${want}.` };
  }
  if ((peer.comment ?? '') !== peerComment(row.id)) {
    return { state: 'changed', peer, reason: `The peer's comment is now "${peer.comment ?? ''}", not "${peerComment(row.id)}".` };
  }
  return { state: 'ok', peer };
}

export interface SiteStatus {
  state: 'waiting' | 'connected' | 'missing';
  reason: string | null;
  /** Seconds since the last handshake; null when there has been none. */
  last_handshake_sec: number | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
  /** Where the site called the hub from ("198.51.100.7:51820"); null before it has. */
  endpoint: string | null;
}

const num = (v: string | undefined): number | null => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** How the site's tunnel stands, from the hub's peers. */
export function siteStatus(row: Pick<RemoteSiteRow, 'id' | 'wg_interface' | 'tunnel_address' | 'public_key'>, peers: Row[]): SiteStatus {
  const m = matchPeer(row, peers);
  if (m.state !== 'ok') {
    return {
      state: 'missing',
      reason: m.state === 'missing' ? "The hub has no peer with this site's key any more." : m.reason,
      last_handshake_sec: null, rx_bytes: null, tx_bytes: null, endpoint: null,
    };
  }
  const p = m.peer;
  const handshake = rosDurationSeconds(p['last-handshake']);
  const addr = p['current-endpoint-address'] || '';
  const port = p['current-endpoint-port'] || '';
  const connected = handshake !== null && handshake < CONNECTED_WITHIN_SEC && !off(p.disabled);
  return {
    state: connected ? 'connected' : 'waiting',
    reason: off(p.disabled) ? "The hub's peer for this site is disabled." : null,
    last_handshake_sec: handshake,
    rx_bytes: num(p.rx),
    tx_bytes: num(p.tx),
    endpoint: addr ? (port ? (addr.includes(':') ? `[${addr}]:${port}` : `${addr}:${port}`) : addr) : null,
  };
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
}

/**
 * Pick the site's address and keep it, in one step: under a lock on the hub,
 * the addresses of the hub's other sites are read and the next free one is
 * stored, so two sites added at once never get the same one. In a preview
 * (Review changes) the transaction is undone.
 */
export async function reserveRemoteSite(s: NewRemoteSite): Promise<{ ok: true; row: RemoteSiteRow; pick: Extract<TunnelPick, { ok: true }> } | { ok: false; status: number; error: string }> {
  try {
    return await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('remote-sites:hub:' || $1::text))`, [s.hubDeviceId]);
      const known = await client.query<{ id: number; name: string }>(`SELECT id, name FROM remote_sites WHERE public_key = $1`, [s.publicKey]);
      if (known.rows[0]) {
        return { ok: false as const, status: 409, error: `This key is already used by the remote site ${known.rows[0].name}. Make a new key for each site.` };
      }
      const others = await client.query<{ tunnel_address: string }>(
        `SELECT tunnel_address FROM remote_sites WHERE hub_device_id = $1 AND wg_interface = $2`, [s.hubDeviceId, s.wgInterface]);
      const pick = nextFreeTunnelAddress(s.hubCidr, [...s.taken, ...others.rows.map((r) => ip(r.tunnel_address))]);
      if (!pick.ok) return pick;
      const row = (await client.query<RemoteSiteRow>(
        `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, hub_endpoint, public_key, site_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [s.name, s.hubDeviceId, s.wgInterface, pick.cidr, s.hubCidr.trim(), s.hubEndpoint, s.publicKey, s.siteId, s.createdBy])).rows[0];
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

/** Remove a site's record and its device, together. */
export async function forgetRemoteSite(row: Pick<RemoteSiteRow, 'id' | 'device_id'>): Promise<void> {
  await transaction(async (client) => {
    await client.query(`DELETE FROM remote_sites WHERE id = $1`, [row.id]);
    if (row.device_id !== null) await client.query(`DELETE FROM devices WHERE id = $1`, [row.device_id]);
  });
}

/**
 * Record the device a site router was added as, and the jump host it is
 * reached through. False when that device is already another site's.
 */
export async function linkDevice(id: number, deviceId: number, jumpHostId: number): Promise<boolean> {
  const rows = await query<{ id: number }>(
    `UPDATE remote_sites SET device_id = $2, jump_host_id = $3
      WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM remote_sites o WHERE o.device_id = $2 AND o.id <> $1)
      RETURNING id`, [id, deviceId, jumpHostId]);
  return rows.length > 0;
}

// ─── The hub as a jump host ───────────────────────────────────────────────────

export interface HubJumpHost { id: number; name: string; site_id: number | null }

/**
 * The jump host that is the hub: one that names it as its router, else one
 * at its address. Null when there is none yet.
 */
export async function findHubJumpHost(hub: Pick<HubDevice, 'id' | 'ip_address'>): Promise<HubJumpHost | null> {
  return queryOne<HubJumpHost>(
    `SELECT id, name, site_id FROM jump_hosts
      WHERE device_id = $1 OR lower(host) = lower($2)
      ORDER BY (device_id = $1) DESC NULLS LAST, id LIMIT 1`, [hub.id, hub.ip_address]);
}

/** Jump hosts per hub, for the hub list. */
export async function hubJumpHosts(hubs: Pick<HubDevice, 'id' | 'ip_address'>[]): Promise<Map<number, HubJumpHost>> {
  const out = new Map<number, HubJumpHost>();
  if (!hubs.length) return out;
  const rows = await query<HubJumpHost & { device_id: number | null; host: string }>(
    `SELECT id, name, site_id, device_id, host FROM jump_hosts
      WHERE device_id = ANY($1::int[]) OR lower(host) = ANY($2::text[]) ORDER BY id`,
    [hubs.map((h) => h.id), hubs.map((h) => h.ip_address.toLowerCase())]);
  for (const h of hubs) {
    const j = rows.find((r) => r.device_id === h.id) ?? rows.find((r) => r.host.toLowerCase() === h.ip_address.toLowerCase());
    if (j) out.set(h.id, { id: j.id, name: j.name, site_id: j.site_id });
  }
  return out;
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
 * Make the hub's jump host from the hub's own login, so it logs in where that
 * login was saved for. Its SSH host key is pinned to the one already pinned
 * for the device, when there is one. Returns its id and name, never the login.
 */
export async function createHubJumpHost(hub: HubDevice, siteId: number | null): Promise<HubJumpHost> {
  const pin = await queryOne<{ fingerprint: string | null; seen_fingerprint: string | null }>(
    `SELECT fingerprint, seen_fingerprint FROM device_identity_pins WHERE device_id = $1 AND kind = 'ssh-host'`, [hub.id]);
  const fingerprint = pin?.fingerprint && !pin.seen_fingerprint && /^[0-9a-f]{64}$/.test(pin.fingerprint) ? pin.fingerprint : null;
  const username = hub.ssh_username || hub.api_username;
  const reencrypt = (v: string | null | undefined) => (v ? encrypt(decrypt(v)) : null);
  const key = reencrypt(hub.ssh_private_key_encrypted);
  const password = key ? null : reencrypt(hub.ssh_password_encrypted || hub.api_password_encrypted);
  const base = `${hub.name}`.slice(0, 80);
  return transaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('remote-sites:jump:' || $1::text))`, [hub.id]);
    const again = await client.query<HubJumpHost>(
      `SELECT id, name, site_id FROM jump_hosts WHERE device_id = $1 OR lower(host) = lower($2)
        ORDER BY (device_id = $1) DESC NULLS LAST, id LIMIT 1`, [hub.id, hub.ip_address]);
    if (again.rows[0]) return again.rows[0];
    let name = `${base} (hub)`;
    const clash = await client.query(`SELECT 1 FROM jump_hosts WHERE name = $1 AND COALESCE(site_id, 0) = COALESCE($2::integer, 0)`, [name, siteId]);
    if (clash.rows.length) name = `${base} (hub ${hub.id})`;
    const row = (await client.query<HubJumpHost>(
      `INSERT INTO jump_hosts (name, site_id, host, port, username, password_encrypted, private_key_encrypted,
                               passphrase_encrypted, host_key_fingerprint, notes, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, name, site_id`,
      [name, siteId, hub.ip_address, hub.ssh_port || 22, username, password, key,
        key ? reencrypt(hub.ssh_key_passphrase_encrypted) : null,
        fingerprint, 'Made for remote sites (#567): logs in with the router\'s own login.', hub.id])).rows[0];
    return row;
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
