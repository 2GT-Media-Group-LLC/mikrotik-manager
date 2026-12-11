/**
 * VPN users as clients (Discussion #486). A router's VPN server knows who is
 * connected and which address each was given; with those as clients, their
 * traffic is booked to them by address instead of "Unattributed (local)".
 *
 * A VPN user has no MAC, and clients are keyed by MAC. The key is
 * `vpn-` and 13 hex characters of a hash of the user, so it can never be
 * mistaken for a MAC and sent to a router as one: every route that acts on a
 * MAC (block, disconnect, Wake-on-LAN) refuses it.
 *
 * Read from what the slow poll already fetches: /ppp/active (L2TP, SSTP,
 * OpenVPN, PPTP, and PPPoE subscribers: on a PPPoE concentrator they have no
 * ARP entries, so without this their traffic was all "Unattributed (local)",
 * Discussion #507),
 * IPsec active peers given an address by mode-config (road warriors), and
 * WireGuard peers whose allowed addresses are single hosts and that
 * handshook in the last three minutes (a site-to-site peer routes subnets).
 */
import { createHash } from 'crypto';
import { rosDurationSeconds } from './rosDuration';

export type VpnService = 'l2tp' | 'sstp' | 'ovpn' | 'pptp' | 'pppoe' | 'wireguard' | 'ipsec';

export interface VpnClient {
  /** The clients row key: `vpn-` and 13 hex characters. */
  key: string;
  /** The VPN user name (PPP secret, IPsec identity, WireGuard peer name). */
  user: string;
  service: VpnService;
  /** The address the user was given inside the VPN. */
  address: string | null;
  /** Where the user connected from (their public address). */
  remote: string | null;
  uptime: string | null;
  /** When the session started (now less its uptime), ISO; null when unknown. */
  since: string | null;
  /** WireGuard: when the peer last handshook, ISO. */
  handshakeAt: string | null;
  /** PPP encryption, or the IPsec state. */
  detail: string | null;
  /** The interface shown as the client's port. */
  iface: string;
}

const PPP_VPN: Record<string, VpnService> = { l2tp: 'l2tp', sstp: 'sstp', ovpn: 'ovpn', pptp: 'pptp', pppoe: 'pppoe' };

/** A WireGuard peer counts as connected this long after its last handshake. */
export const WG_ACTIVE_SEC = 180;

/** The row key for a user: the same user over L2TP or SSTP is one client. */
export function vpnKey(kind: 'ppp' | 'wireguard' | 'ipsec', id: string): string {
  return `vpn-${createHash('sha256').update(`${kind}:${id}`).digest('hex').slice(0, 13)}`;
}

/** True for a key made by vpnKey. */
export function isVpnKey(key: string | null | undefined): boolean {
  return /^vpn-[0-9a-f]{13}$/.test(key ?? '');
}

const text = (v: string | undefined | null): string | null => {
  const s = (v ?? '').trim();
  return s ? s : null;
};
/** "10.8.0.5/32" → "10.8.0.5". */
const host = (v: string | null): string | null => (v ? v.split('/')[0] || null : null);

export interface WireguardPeerRow {
  peer_id: string; interface: string | null; name: string | null; public_key: string | null;
  endpoint: string | null; allowed_address: string | null; last_handshake_sec: number | null;
  disabled: boolean; interface_disabled: boolean;
}

export function vpnClientsFrom(input: {
  pppActive?: Record<string, string>[];
  ipsecActive?: Record<string, string>[];
  wgPeers?: WireguardPeerRow[];
}, now: Date = new Date()): VpnClient[] {
  const out = new Map<string, VpnClient>();
  // A time in the past, so the page can say "since" without going stale between polls.
  const ago = (sec: number | null): string | null => (sec == null ? null : new Date(now.getTime() - sec * 1000).toISOString());
  for (const s of input.pppActive ?? []) {
    const service = PPP_VPN[(s['service'] || '').toLowerCase()];
    const user = text(s['name']);
    if (!service || !user) continue;
    const key = vpnKey('ppp', user);
    // One row per user: a second session of the same user (two devices) is
    // the same person; the first address is kept.
    if (out.has(key)) continue;
    out.set(key, {
      key, user, service, address: host(text(s['address'])), remote: text(s['caller-id']),
      uptime: text(s['uptime']), since: ago(rosDurationSeconds(s['uptime'])), handshakeAt: null,
      detail: text(s['encoding']), iface: `<${service}-${user}>`.slice(0, 50),
    });
  }
  for (const p of input.ipsecActive ?? []) {
    const address = host(text(p['dynamic-address']));
    if (!address) continue; // not a road warrior given an address
    const user = text(p['xauth-user']) ?? text(p['id']) ?? text(p['remote-address']);
    if (!user) continue;
    const key = vpnKey('ipsec', user);
    if (out.has(key)) continue;
    out.set(key, {
      key, user, service: 'ipsec', address, remote: text(p['remote-address']),
      uptime: text(p['uptime']), since: ago(rosDurationSeconds(p['uptime'])), handshakeAt: null,
      detail: text(p['state']), iface: 'ipsec',
    });
  }
  for (const w of input.wgPeers ?? []) {
    if (w.disabled || w.interface_disabled) continue;
    if (w.last_handshake_sec == null || w.last_handshake_sec > WG_ACTIVE_SEC) continue;
    const allowed = (w.allowed_address ?? '').split(',').map((a) => a.trim()).filter(Boolean);
    // A road warrior: every allowed address a single host. A site's peer routes networks.
    if (allowed.length === 0 || !allowed.every((a) => /\/(32|128)$/.test(a))) continue;
    const id = w.public_key || `${w.interface}:${w.peer_id}`;
    const user = text(w.name) ?? `peer ${(w.public_key ?? w.peer_id).slice(0, 8)}`;
    const key = vpnKey('wireguard', id);
    if (out.has(key)) continue;
    // The IPv4 address first, when the peer has both.
    const v4 = allowed.find((a) => a.includes('.'));
    // The endpoint without its port.
    const remote = w.endpoint ? w.endpoint.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1') : null;
    out.set(key, {
      key, user, service: 'wireguard', address: host(v4 ?? allowed[0]), remote,
      uptime: null, since: null, handshakeAt: ago(w.last_handshake_sec), detail: null,
      iface: (w.interface || 'wireguard').slice(0, 50),
    });
  }
  return [...out.values()];
}
