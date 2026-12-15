/**
 * Site-to-site IPsec setup (#469): two networks joined by an IKEv2 tunnel,
 * in the spirit of the CAPsMAN quick set. Pure, so it is tested without a
 * device: the route reads each end, this plans its writes.
 *
 *   policy  Policy-based: one policy for each pair of local and remote
 *           subnets. Any RouterOS 7.
 *   route   Route-based: GRE over IPsec. Each link is a GRE interface whose
 *           packets an IPsec transport policy encrypts (GRE between the two
 *           WAN addresses, nothing else), and routes to the remote subnets go
 *           through it. One or two links (Ron, #469): a second over another
 *           WAN, with a higher distance. GRE keepalive takes a link's
 *           interface down when the far end stops answering, so its routes go
 *           inactive and the other link's take over, with no scripts.
 *
 *           Not XFRM: on RouterOS 7.25.2 (CHR, 2026-12-02) the waiting end of
 *           an XFRM tunnel with a 0.0.0.0/0 policy dropped its own traffic
 *           while the SA was up, its XFRM interfaces didn't run, and a second
 *           group's policy for the same networks was marked invalid.
 *
 * Everything it makes on a device is named `mtm-<name>` (the second link's
 * `mtm-<name>-2`) or commented `mtm ipsec <name>`, so running it again
 * updates the same items and removing the tunnel finds them all. The
 * pre-shared key is sent, never stored or read back.
 *
 * Firewall, only where the device's own firewall needs it (MikroTik's
 * site-to-site guide): IKE and ESP from the other end accepted before the
 * input chain's first drop, a source NAT bypass before the first NAT rule
 * that would catch the tunnel's traffic, and a FastTrack bypass when the
 * forward chain has FastTrack without the default IPsec accept rules first
 * (policy-based only: GRE's own packets come from the router, not FastTrack).
 */
import { cidrText, contains, ipToInt, parseCidr, type Cidr } from './ipv4Renumber';

type Row = Record<string, string>;

export type IpsecMode = 'policy' | 'route';
export type IpsecEndKey = 'a' | 'b';
export const DH_GROUPS = ['ecp256', 'ecp384', 'ecp521', 'modp2048', 'modp3072', 'modp4096'] as const;
export type DhGroup = typeof DH_GROUPS[number];
export const DH_NUMBER: Record<DhGroup, number> = { ecp256: 19, ecp384: 20, ecp521: 21, modp2048: 14, modp3072: 15, modp4096: 16 };
/** Below this, warn: Ron asked for groups 19, 20 or 21 (#469). */
const STRONG_DH = new Set<DhGroup>(['ecp256', 'ecp384', 'ecp521']);
export const CIPHERS = ['aes-256-gcm', 'aes-128-gcm', 'aes-256-cbc'] as const;
export type Phase2Cipher = typeof CIPHERS[number];

export const MAX_SUBNETS = 16;
export const MAX_LINKS = 2;
/** GRE inside IPsec: room for both headers. */
const GRE_MTU = '1400';
/** A link is down after 4 unanswered keepalives 5 s apart. */
const GRE_KEEPALIVE = '5s,4';

export interface IpsecEndInput {
  /** The device in MTM, or null for a device outside it (configured by hand). */
  deviceId: number | null;
  /** The device's name, or a label for one outside MTM. */
  name: string;
  /** Its networks the tunnel carries, as subnets. */
  subnets: string[];
}

export interface IpsecLinkInput {
  /** Where B reaches A: an IPv4 address or a DNS name. Empty: A has no fixed address (A starts the tunnel). */
  aAddress: string;
  bAddress: string;
  /** Route-based: the GRE link's own subnet, a /30 or /31; A takes the first address, B the second. */
  tunnel: string;
  /** Route-based: the routes' distance; the lower one carries the traffic. */
  distance: number;
}

export interface IpsecTunnelInput {
  name: string;
  mode: IpsecMode;
  a: IpsecEndInput;
  b: IpsecEndInput;
  links: IpsecLinkInput[];
  /** The end that starts the tunnel; the other waits for it (passive). */
  initiator: IpsecEndKey;
  dh: DhGroup;
  cipher: Phase2Cipher;
  /** Pre-shared key. Empty keeps the one on the device (an edit). */
  psk: string;
}

/** What one end has now. A menu the device lacks is null. */
export interface IpsecLive {
  profiles: Row[];
  proposals: Row[];
  peers: Row[];
  identities: Row[];
  policies: Row[];
  gre: Row[];
  addresses: Row[];
  routes: Row[];
  filter: Row[];
  nat: Row[];
  addressLists: Row[];
  /** How long the read took, in ms: the address lists apart, as the slow part on a big blocklist (Discussion #85). */
  readMs?: { settings: number; addressLists: number };
}

export interface IpsecStep {
  command: string;
  params: Row;
  description: string;
}

export interface IpsecEndPlan {
  steps: IpsecStep[];
  warnings: string[];
  /** With any, nothing is applied on this end. */
  problems: string[];
}

export const tunnelBase = (name: string) => `mtm-${name}`;
export const tunnelComment = (name: string) => `mtm ipsec ${name}`;
export const linkName = (name: string, i: number) => `${tunnelBase(name)}${i ? `-${i + 1}` : ''}`;
const other = (e: IpsecEndKey): IpsecEndKey => (e === 'a' ? 'b' : 'a');

/**
 * Whether the waiting end on MTM can't name the end that starts the tunnel by
 * its address: it has none, or only a DNS name, which RouterOS refuses on a
 * passive peer ("DNS can not be used with passive peer", #605). That end then
 * waits for any address, and the two know each other by name instead.
 */
function waitsForAny(input: IpsecTunnelInput, l: IpsecLinkInput): boolean {
  const starter = input.initiator === 'a' ? l.aAddress : l.bAddress;
  if (!starter) return true;
  return !isIpv4(starter) && input[other(input.initiator)].deviceId !== null;
}

/** The two ends identify by name: one has no fixed address, or the waiting end waits for any. */
const byName = (input: IpsecTunnelInput, l: IpsecLinkInput) => !l.aAddress || !l.bAddress || waitsForAny(input, l);
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

/** A DNS name: dot-separated labels, the last one starting with a letter. Label by label, so no backtracking regex. */
function isHostname(s: string): boolean {
  const labels = s.split('.');
  if (s.length > 253 || labels.length < 2) return false;
  return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l)) && /^[a-z]/i.test(labels[labels.length - 1]);
}
export const isIpv4 = (s: string) => ipToInt(s) !== null && s.split('.').length === 4;
/** An address the other end can reach: IPv4, or a DNS name (an IP Cloud name, say). */
export const isPeerAddress = (s: string) => isIpv4(s) || isHostname(s);

/** The pre-shared key's rules: long and plain, so it pastes into any other device. */
export function pskError(psk: string, canKeep: boolean): string | null {
  if (!psk) return canKeep ? null : 'Enter a pre-shared key, or generate one.';
  if (psk.length < 16) return 'Use a pre-shared key of at least 16 characters.';
  if (psk.length > 128) return 'A pre-shared key is at most 128 characters.';
  if (!/^[\x21-\x7e]+$/.test(psk) || /["'\\$`]/.test(psk)) return 'Use letters, digits and punctuation in the pre-shared key, without quotes, backslashes, $ or `.';
  return null;
}

function overlaps(x: Cidr, y: Cidr): boolean {
  return contains(x.prefix <= y.prefix ? x : y, (x.prefix <= y.prefix ? y : x).base);
}

/** A /30's or /31's two usable addresses: A's and B's. */
export function linkHosts(tunnel: string): { a: string; b: string; prefix: number } | null {
  const c = parseCidr(tunnel);
  if (!c || (c.prefix !== 30 && c.prefix !== 31)) return null;
  const first = c.prefix === 30 ? c.base + 1 : c.base;
  const ip = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  return { a: ip(first), b: ip(first + 1), prefix: c.prefix };
}

/**
 * Checks a request as the UI does. `existing` is the stored tunnel when
 * editing it: its name and mode stay, and an empty key keeps the device's.
 */
export function parseIpsecTunnel(body: unknown, existing?: { name: string; mode: IpsecMode } | null): { input: IpsecTunnelInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = existing?.name ?? (typeof b.name === 'string' ? b.name.trim().toLowerCase() : '');
  if (!/^[a-z0-9][a-z0-9-]{0,22}$/.test(name)) return { error: 'Name the tunnel with up to 23 lowercase letters, digits and dashes, e.g. "office-2".' };
  const mode: IpsecMode = existing?.mode ?? (b.mode === 'route' ? 'route' : b.mode === 'policy' ? 'policy' : ('' as IpsecMode));
  if (mode !== 'policy' && mode !== 'route') return { error: 'Choose policy-based or route-based.' };

  const end = (raw: unknown, label: string): IpsecEndInput | string => {
    const e = (raw ?? {}) as Record<string, unknown>;
    const deviceId = e.deviceId === null || e.deviceId === undefined ? null : Number(e.deviceId);
    if (deviceId !== null && (!Number.isInteger(deviceId) || deviceId <= 0)) return `Choose the device for ${label}.`;
    const nameText = typeof e.name === 'string' ? e.name.trim().slice(0, 64) : '';
    if (deviceId === null && !nameText) return `Name the device for ${label}.`;
    const list = Array.isArray(e.subnets) ? e.subnets : [];
    if (list.length === 0) return `Add at least one network for ${label}.`;
    if (list.length > MAX_SUBNETS) return `At most ${MAX_SUBNETS} networks for ${label}.`;
    const subnets: string[] = [];
    for (const s of list) {
      const c = typeof s === 'string' && /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(s.trim()) ? parseCidr(s) : null;
      if (!c) return `${String(s)} isn't a network (${label}): write it as 10.1.0.0/24.`;
      if (c.prefix < 8) return `${cidrText(c)} is too wide for a tunnel network (${label}).`;
      const text = cidrText(c);
      if (!subnets.includes(text)) subnets.push(text);
    }
    return { deviceId, name: nameText, subnets };
  };
  const a = end(b.a, 'the first site');
  if (typeof a === 'string') return { error: a };
  const bEnd = end(b.b, 'the second site');
  if (typeof bEnd === 'string') return { error: bEnd };
  if (a.deviceId === null && bEnd.deviceId === null) return { error: 'At least one end must be a device in MikroTik Manager.' };
  if (a.deviceId !== null && a.deviceId === bEnd.deviceId) return { error: 'Choose two different devices.' };
  for (const x of a.subnets) {
    for (const y of bEnd.subnets) {
      if (overlaps(parseCidr(x)!, parseCidr(y)!)) return { error: `${x} and ${y} overlap: the two sites need different networks.` };
    }
  }

  const initiator: IpsecEndKey = b.initiator === 'b' ? 'b' : 'a';
  const rawLinks = Array.isArray(b.links) ? b.links : [];
  if (rawLinks.length === 0) return { error: 'Add the link.' };
  if (rawLinks.length > (mode === 'route' ? MAX_LINKS : 1)) {
    return { error: mode === 'route' ? `At most ${MAX_LINKS} links.` : 'A policy-based tunnel has one link; use route-based for two.' };
  }
  const links: IpsecLinkInput[] = [];
  for (const [i, raw] of rawLinks.entries()) {
    const l = (raw ?? {}) as Record<string, unknown>;
    const what = rawLinks.length > 1 ? ` (link ${i + 1})` : '';
    const addr = (k: 'aAddress' | 'bAddress', key: IpsecEndKey) => {
      const v = typeof l[k] === 'string' ? (l[k] as string).trim().toLowerCase() : '';
      if (!v) return key === initiator ? '' : null;
      return isPeerAddress(v) ? v : undefined;
    };
    const aAddress = addr('aAddress', 'a');
    const bAddress = addr('bAddress', 'b');
    for (const [v, k] of [[aAddress, 'a'], [bAddress, 'b']] as const) {
      const label = k === 'a' ? 'the first site' : 'the second site';
      if (v === undefined) return { error: `Enter ${label}'s address as an IPv4 address or a DNS name${what}.` };
      if (v === null) return { error: `Enter the address where the other end reaches ${label}${what}: it waits for the tunnel, so it needs one.` };
      if (mode === 'route' && !isIpv4(v)) {
        return { error: `Route-based runs GRE between the two ends' own addresses, so ${label} needs an IPv4 address${what}, not a DNS name or none. Use policy-based for an end behind NAT or with a dynamic address.` };
      }
    }
    let tunnel = '';
    let distance = 1;
    if (mode === 'route') {
      const t = typeof l.tunnel === 'string' ? l.tunnel.trim() : '';
      const hosts = linkHosts(t);
      if (!hosts) return { error: `Enter the link's own subnet as a /30 or /31, e.g. 172.31.255.0/30${what}.` };
      tunnel = cidrText(parseCidr(t)!);
      for (const s of [...a.subnets, ...bEnd.subnets]) {
        if (overlaps(parseCidr(tunnel)!, parseCidr(s)!)) return { error: `The link subnet ${tunnel} overlaps ${s}${what}.` };
      }
      distance = Number(l.distance ?? (i + 1));
      if (!Number.isInteger(distance) || distance < 1 || distance > 254) return { error: `The distance is 1 to 254${what}.` };
    }
    links.push({ aAddress: aAddress as string, bAddress: bAddress as string, tunnel, distance });
  }
  if (links.length === 2) {
    const [x, y] = links;
    if (x.aAddress === y.aAddress && x.bAddress === y.bAddress) return { error: 'The two links need different addresses at one end at least: each runs over its own WAN.' };
    if (a.deviceId !== null && x.bAddress === y.bAddress) return { error: 'The two links reach the second site at the same address. Give each link its own address there.' };
    if (bEnd.deviceId !== null && x.aAddress === y.aAddress) return { error: 'The two links reach the first site at the same address. Give each link its own address there.' };
    if (overlaps(parseCidr(x.tunnel)!, parseCidr(y.tunnel)!)) return { error: 'The two links need different link subnets.' };
    if (x.distance === y.distance) return { error: 'Give the two links different distances: the lower one carries the traffic, the other takes over.' };
  }

  const dh = DH_GROUPS.includes(b.dh as DhGroup) ? (b.dh as DhGroup) : 'ecp256';
  const cipher = CIPHERS.includes(b.cipher as Phase2Cipher) ? (b.cipher as Phase2Cipher) : 'aes-256-gcm';
  const psk = typeof b.psk === 'string' ? b.psk : '';
  const keyError = pskError(psk, !!existing);
  if (keyError) return { error: keyError };
  return { input: { name, mode, a, b: bEnd, links, initiator, dh, cipher, psk } };
}

/** Warnings about the tunnel as a whole, for the plan. */
export function tunnelWarnings(input: IpsecTunnelInput): string[] {
  const w: string[] = [];
  if (!STRONG_DH.has(input.dh)) {
    w.push(`Diffie-Hellman group ${DH_NUMBER[input.dh]} (${input.dh}) is weaker than groups 19, 20 and 21. Use it only when the other end can't do better.`);
  }
  if (input.cipher === 'aes-256-cbc') w.push('AES-CBC is slower than AES-GCM on most routers. Use it only when the other end needs it.');
  if (input.mode === 'route' && input.links.length === 1) {
    w.push('One link: when it fails, the sites lose each other until it comes back. A second link over another WAN, with a higher distance, takes over by itself.');
  }
  return w;
}

/**
 * The settings for an end outside MTM, to enter on it by hand. The key is
 * included only when it was just entered (the UI shows it once).
 */
export function externalSettings(input: IpsecTunnelInput, end: IpsecEndKey): { label: string; value: string }[] {
  const mine = input[end];
  const theirs = input[other(end)];
  const out: { label: string; value: string }[] = [
    { label: 'IKE version', value: 'IKEv2' },
    { label: 'Authentication', value: input.psk ? `Pre-shared key: ${input.psk}` : 'Pre-shared key (unchanged)' },
    { label: 'Phase 1', value: `AES-256, SHA-256, DH group ${DH_NUMBER[input.dh]} (${input.dh})` },
    {
      label: 'Phase 2',
      value: `ESP ${input.cipher.startsWith('aes-256-gcm') ? 'AES-256-GCM' : input.cipher === 'aes-128-gcm' ? 'AES-128-GCM' : 'AES-256-CBC with SHA-256'}, PFS group ${DH_NUMBER[input.dh]}`,
    },
  ];
  input.links.forEach((l, i) => {
    const what = input.links.length > 1 ? ` (link ${i + 1})` : '';
    const remote = end === 'a' ? l.bAddress : l.aAddress;
    const local = end === 'a' ? l.aAddress : l.bAddress;
    out.push({ label: `Remote gateway${what}`, value: remote });
    out.push({ label: `Its own address${what}`, value: local || 'any (it starts the tunnel)' });
    if (byName(input, l)) {
      const base = tunnelBase(input.name);
      out.push({ label: `Identities${what}`, value: `its own ID FQDN ${base}-${end}, the remote ID FQDN ${base}-${other(end)}` });
    }
    if (input.mode === 'route') {
      const h = linkHosts(l.tunnel)!;
      out.push({ label: `GRE tunnel${what}`, value: `from ${local} to ${remote}, keepalive 5 s, MTU 1400; address ${end === 'a' ? h.a : h.b}/${h.prefix}, the other end ${end === 'a' ? h.b : h.a}` });
    }
  });
  if (input.mode === 'route') {
    out.push({ label: 'IPsec policy', value: 'Transport mode, protocol GRE (47) between the two addresses above' });
    out.push({ label: 'Routes', value: `${theirs.subnets.join(', ')} through the GRE tunnel${input.links.length > 1 ? 's, by distance' : ''}` });
  } else {
    out.push({ label: 'Local networks', value: mine.subnets.join(', ') });
    out.push({ label: 'Remote networks', value: theirs.subnets.join(', ') });
  }
  out.push({ label: 'Starts the tunnel', value: input.initiator === end ? 'This device' : `${theirs.name} (this device waits for it)` });
  return out;
}

// ─── One end's writes ─────────────────────────────────────────────────────────

interface Menu {
  path: string;
  /** This tunnel's item: its key; null for anything else. */
  own: (r: Row, t: Owned) => string | null;
  label: (r: Row) => string;
}

interface Owned { names: Set<string>; comment: string; lists: Set<string> }

const nameOwn = (r: Row, t: Owned) => (t.names.has(r.name) ? r.name : null);
const commentOwn = (key: (r: Row) => string) => (r: Row, t: Owned) => (r.comment === t.comment && !yes(r.dynamic) ? key(r) : null);
/** Firewall rules are commented "mtm ipsec <name>: <what>", one comment each. */
const ruleOwn = (r: Row, t: Owned) => ((r.comment ?? '').startsWith(`${t.comment}: `) && !yes(r.dynamic) ? r.comment : null);
const MENUS = {
  profile: { path: '/ip/ipsec/profile', own: nameOwn, label: (r) => `profile ${r.name}` },
  proposal: { path: '/ip/ipsec/proposal', own: nameOwn, label: (r) => `proposal ${r.name}` },
  gre: { path: '/interface/gre', own: nameOwn, label: (r) => `GRE interface ${r.name}` },
  address: { path: '/ip/address', own: commentOwn((r) => `${r.interface}|${r.address}`), label: (r) => `address ${r.address} on ${r.interface}` },
  peer: { path: '/ip/ipsec/peer', own: nameOwn, label: (r) => `peer ${r.name}` },
  identity: {
    path: '/ip/ipsec/identity',
    own: (r, t) => (t.names.has(r.peer) && !yes(r.dynamic) ? r.peer : null),
    label: (r) => `identity for ${r.peer}`,
  },
  policy: {
    path: '/ip/ipsec/policy',
    own: commentOwn((r) => `${r.group || 'default'}|${r['src-address']}|${r['dst-address']}`),
    label: (r) => `policy ${r['src-address']} to ${r['dst-address']}`,
  },
  addressList: {
    path: '/ip/firewall/address-list',
    own: (r, t) => (t.lists.has(r.list) && !yes(r.dynamic) ? `${r.list}|${r.address}` : null),
    label: (r) => `${r.address} in ${r.list}`,
  },
  filter: { path: '/ip/firewall/filter', own: ruleOwn, label: (r) => `firewall rule "${r.comment}"` },
  nat: { path: '/ip/firewall/nat', own: ruleOwn, label: (r) => `NAT rule "${r.comment}"` },
  route: { path: '/ip/route', own: commentOwn((r) => `${r['dst-address']}|${r.gateway}`), label: (r) => `route to ${r['dst-address']} via ${r.gateway}` },
} satisfies Record<string, Menu>;
type MenuKey = keyof typeof MENUS;
/** Adds go in this order; removals go in reverse. */
const ORDER: MenuKey[] = ['profile', 'proposal', 'gre', 'address', 'peer', 'identity', 'policy', 'addressList', 'filter', 'nat', 'route'];
const LIVE: Record<MenuKey, keyof IpsecLive> = {
  profile: 'profiles', proposal: 'proposals', gre: 'gre', address: 'addresses', peer: 'peers',
  identity: 'identities', policy: 'policies', addressList: 'addressLists', filter: 'filter', nat: 'nat', route: 'routes',
};
/** The menus whose writes may come from a plan, for the device writer. */
export const IPSEC_WRITE_PATHS = new Set(Object.values(MENUS).map((m) => m.path));

interface Want { menu: MenuKey; key: string; params: Row; describe: string; placeBefore?: string; secret?: string }

function owned(name: string): Owned {
  const base = tunnelBase(name);
  return {
    names: new Set([linkName(name, 0), linkName(name, 1)]),
    comment: tunnelComment(name),
    lists: new Set([`${base}-local`, `${base}-remote`, `${base}-peers`]),
  };
}

/** Values RouterOS prints differently from how they are set. */
function same(menu: MenuKey, k: string, want: string, have: string | undefined): boolean {
  const h = have ?? '';
  if (want === h) return true;
  const bool = (v: string) => (v === 'yes' || v === 'true' ? 'y' : v === 'no' || v === 'false' ? 'n' : v);
  if (bool(want) === bool(h)) return true;
  // A flag that is off isn't printed at all (a peer's passive, say).
  if (bool(want) === 'n' && h === '') return true;
  // A peer address set as 203.0.113.1/32 may print without the /32, and the other way round.
  if (menu === 'peer' && k === 'address' && want.replace(/\/32$/, '') === h.replace(/\/32$/, '')) return true;
  // A peer for any address prints none.
  if (menu === 'peer' && k === 'address' && want === '0.0.0.0/0' && h === '') return true;
  if (k === 'distance' && Number(want) === Number(h)) return true;
  return false;
}

/** The input chain's first drop or reject: our accept rules go before it. */
function firstDrop(filter: Row[], chain: string): Row | undefined {
  return filter.find((r) => r.chain === chain && !yes(r.disabled) && !yes(r.dynamic) && (r.action === 'drop' || r.action === 'reject'));
}

const NAT_ACTIONS = new Set(['masquerade', 'src-nat', 'same', 'netmap']);

/**
 * The first source NAT rule that would rewrite the tunnel's traffic, so it
 * leaves the router unencrypted (policy) or with the wrong source (route).
 */
function natInTheWay(nat: Row[], mode: IpsecMode, own: Owned): Row | undefined {
  return nat.find((r) => {
    if (r.chain !== 'srcnat' || yes(r.disabled) || yes(r.dynamic) || !NAT_ACTIONS.has(r.action) || r.comment === own.comment) return false;
    if (/out,\s*none/.test(r['ipsec-policy'] ?? '')) return false;
    if (mode === 'route') return !r['out-interface'] && !r['out-interface-list'];
    return true;
  });
}

/** A FastTrack rule with no IPsec accept rules before it takes the tunnel's connections. */
function fasttrackInTheWay(filter: Row[]): Row | undefined {
  const forward = filter.filter((r) => r.chain === 'forward' && !yes(r.disabled) && !yes(r.dynamic));
  const ft = forward.findIndex((r) => r.action === 'fasttrack-connection');
  if (ft < 0) return undefined;
  const before = forward.slice(0, ft).filter((r) => r.action === 'accept');
  const hasIn = before.some((r) => /in,\s*ipsec/.test(r['ipsec-policy'] ?? ''));
  const hasOut = before.some((r) => /out,\s*ipsec/.test(r['ipsec-policy'] ?? ''));
  return hasIn && hasOut ? undefined : forward[ft];
}

function onDevice(addresses: Row[], ip: string): Row | undefined {
  return addresses.find((r) => !yes(r.disabled) && (r.address ?? '').split('/')[0] === ip);
}

/** What this end should have. */
function wanted(input: IpsecTunnelInput, end: IpsecEndKey, live: IpsecLive, own: Owned, warnings: string[], problems: string[]): Want[] {
  const { name, mode } = input;
  const base = tunnelBase(name);
  const mine = input[end];
  const theirs = input[other(end)];
  const passive = input.initiator !== end;
  const gcm = input.cipher.endsWith('-gcm');
  const w: Want[] = [];

  w.push({ menu: 'profile', key: base, describe: `Add the phase 1 profile ${base}`,
    params: { name: base, 'hash-algorithm': 'sha256', 'enc-algorithm': 'aes-256', 'dh-group': input.dh } });
  w.push({ menu: 'proposal', key: base, describe: `Add the phase 2 proposal ${base}`,
    params: { name: base, 'auth-algorithms': gcm ? '' : 'sha256', 'enc-algorithms': input.cipher, 'pfs-group': input.dh } });

  const peerAddrs: string[] = [];
  let anyDynamicRemote = false;
  input.links.forEach((l, i) => {
    const ln = linkName(name, i);
    const what = input.links.length > 1 ? ` (link ${i + 1})` : '';
    const local = end === 'a' ? l.aAddress : l.bAddress;
    const remote = end === 'a' ? l.bAddress : l.aAddress;
    if (!remote) anyDynamicRemote = true; else peerAddrs.push(remote);

    if (mode === 'route') {
      const h = linkHosts(l.tunnel)!;
      const ip = end === 'a' ? h.a : h.b;
      if (!onDevice(live.addresses, local)) {
        problems.push(`${local}${what} isn't an address of ${mine.name}. Route-based needs each end's address on the device itself, with no NAT in front; use policy-based through NAT.`);
      }
      w.push({ menu: 'gre', key: ln, describe: `Add the GRE interface ${ln} from ${local} to ${remote}`,
        params: { name: ln, 'local-address': local, 'remote-address': remote, keepalive: GRE_KEEPALIVE, mtu: GRE_MTU, comment: own.comment } });
      w.push({ menu: 'address', key: `${ln}|${ip}/${h.prefix}`, describe: `Give ${ln} the address ${ip}/${h.prefix}`,
        params: { address: `${ip}/${h.prefix}`, interface: ln, comment: own.comment } });
      const clash = live.addresses.find((r) => r.comment !== own.comment && !yes(r.dynamic) && (() => {
        const c = parseCidr(r.address ?? '');
        return !!c && overlaps(c, parseCidr(l.tunnel)!);
      })());
      if (clash) problems.push(`The link subnet ${l.tunnel}${what} overlaps ${clash.address} on ${clash.interface}. Choose another.`);
    }

    // Behind NAT: the address the other end uses isn't on this device, so no local-address.
    const localOnDevice = local && isIpv4(local) ? onDevice(live.addresses, local) : undefined;
    if (mode === 'policy' && local && isIpv4(local) && !localOnDevice) {
      warnings.push(passive
        ? `${local}${what} isn't an address of ${mine.name}: the router in front of it must forward UDP 500 and 4500 to ${mine.name}.`
        : `${local}${what} isn't an address of ${mine.name}, so it is taken to be behind NAT. The tunnel uses NAT traversal (UDP 4500).`);
    }
    const anyAddress = passive && waitsForAny(input, l);
    const peer: Row = {
      name: ln,
      address: anyAddress ? '0.0.0.0/0' : isIpv4(remote) ? `${remote}/32` : remote,
      'exchange-mode': 'ike2',
      profile: base,
      passive: passive ? 'yes' : 'no',
      comment: own.comment,
    };
    if (localOnDevice) peer['local-address'] = local;
    const peerFor = !anyAddress ? remote : remote ? `any address (${remote} is a DNS name, which a waiting peer can't use)` : 'any address';
    w.push({ menu: 'peer', key: ln, describe: `Add the peer ${ln} for ${peerFor}${passive ? ', waiting for the other end' : ''}`, params: peer });
    if (anyAddress) {
      const catchAll = live.peers.find((p) => !own.names.has(p.name) && !yes(p.disabled) && ['0.0.0.0/0', '::/0', ''].includes(p.address ?? ''));
      if (catchAll) problems.push(`${mine.name} already has a peer for any address (${catchAll.name || catchAll['.id']}). It can't wait for a second one: give ${theirs.name} a fixed IPv4 address.`);
    }

    const identity: Row = { peer: ln, 'auth-method': 'pre-shared-key', comment: own.comment };
    if (byName(input, l)) {
      // One end without a fixed address, or waiting for any: the two ends know each other by name instead.
      identity['my-id'] = `fqdn:${base}-${end}`;
      identity['remote-id'] = `fqdn:${base}-${other(end)}`;
    }
    w.push({ menu: 'identity', key: ln, describe: `Add the pre-shared key identity for ${ln}`, params: identity, secret: input.psk || undefined });

    if (mode === 'route') {
      // Transport mode, GRE between the two addresses only: nothing else can match it.
      const h = linkHosts(l.tunnel)!;
      const far = end === 'a' ? h.b : h.a;
      w.push({ menu: 'policy', key: `default|${local}/32|${remote}/32`, describe: `Add the policy that encrypts ${ln}'s GRE packets`,
        params: { peer: ln, tunnel: 'no', protocol: 'gre', 'src-address': `${local}/32`, 'dst-address': `${remote}/32`, proposal: base, comment: own.comment } });
      for (const s of theirs.subnets) {
        w.push({ menu: 'route', key: `${s}|${far}`, describe: `Route ${s} through ${ln} (${far})${input.links.length > 1 ? `, distance ${l.distance}` : ''}`,
          params: { 'dst-address': s, gateway: far, distance: String(l.distance), comment: own.comment } });
      }
    }
  });

  if (mode === 'policy') {
    for (const src of mine.subnets) {
      for (const dst of theirs.subnets) {
        w.push({ menu: 'policy', key: `default|${src}|${dst}`, describe: `Add the policy ${src} to ${dst}`,
          params: { peer: base, tunnel: 'yes', 'src-address': src, 'dst-address': dst, proposal: base, level: 'unique', comment: own.comment } });
      }
    }
  }

  // Firewall, only where it is needed.
  const lists = { local: `${base}-local`, remote: `${base}-remote`, peers: `${base}-peers` };
  const drop = firstDrop(live.filter, 'input');
  if (drop) {
    const src: Row = anyDynamicRemote ? {} : { 'src-address-list': lists.peers };
    if (!anyDynamicRemote) {
      for (const p of peerAddrs) w.push({ menu: 'addressList', key: `${lists.peers}|${p}`, describe: `Add ${p} to the address list ${lists.peers}`, params: { list: lists.peers, address: p, comment: own.comment } });
    }
    w.push({ menu: 'filter', key: `${own.comment}: IKE`, describe: `Accept IKE (UDP 500, 4500) from ${theirs.name}`, placeBefore: drop['.id'],
      params: { chain: 'input', action: 'accept', protocol: 'udp', 'dst-port': '500,4500', ...src, comment: `${own.comment}: IKE` } });
    w.push({ menu: 'filter', key: `${own.comment}: ESP`, describe: `Accept ESP from ${theirs.name}`, placeBefore: drop['.id'],
      params: { chain: 'input', action: 'accept', protocol: 'ipsec-esp', ...src, comment: `${own.comment}: ESP` } });
    if (mode === 'route') {
      w.push({ menu: 'filter', key: `${own.comment}: GRE`, describe: `Accept GRE from ${theirs.name}, only through IPsec`, placeBefore: drop['.id'],
        params: { chain: 'input', action: 'accept', protocol: 'gre', 'ipsec-policy': 'in,ipsec', ...src, comment: `${own.comment}: GRE` } });
    }
    if (anyDynamicRemote) warnings.push(`${mine.name} accepts IKE and ESP from any address: ${theirs.name} has no fixed address.`);
  }
  const nat = natInTheWay(live.nat, mode, own);
  const ft = mode === 'policy' ? fasttrackInTheWay(live.filter) : undefined;
  if (nat || ft) {
    for (const s of mine.subnets) w.push({ menu: 'addressList', key: `${lists.local}|${s}`, describe: `Add ${s} to the address list ${lists.local}`, params: { list: lists.local, address: s, comment: own.comment } });
    for (const s of theirs.subnets) w.push({ menu: 'addressList', key: `${lists.remote}|${s}`, describe: `Add ${s} to the address list ${lists.remote}`, params: { list: lists.remote, address: s, comment: own.comment } });
  }
  if (nat) {
    w.push({ menu: 'nat', key: `${own.comment}: no NAT`, describe: `Leave the tunnel's traffic out of source NAT (before "${nat.comment || nat.action}")`, placeBefore: nat['.id'],
      params: { chain: 'srcnat', action: 'accept', 'src-address-list': lists.local, 'dst-address-list': lists.remote, comment: `${own.comment}: no NAT` } });
  }
  if (ft) {
    for (const [dir, s, d] of [['out', lists.local, lists.remote], ['in', lists.remote, lists.local]] as const) {
      w.push({ menu: 'filter', key: `${own.comment}: no FastTrack ${dir}`, describe: `Keep the tunnel's ${dir === 'out' ? 'outgoing' : 'incoming'} connections out of FastTrack`, placeBefore: ft['.id'],
        params: { chain: 'forward', action: 'accept', 'connection-state': 'established,related', 'src-address-list': s, 'dst-address-list': d, comment: `${own.comment}: no FastTrack ${dir}` } });
    }
  }

  // The networks this end offers should be its own.
  const connected = live.addresses.filter((r) => !yes(r.disabled)).map((r) => parseCidr(r.address ?? '')).filter((c): c is Cidr => !!c);
  for (const s of mine.subnets) {
    const c = parseCidr(s)!;
    if (!connected.some((x) => overlaps(x, c)) && !live.routes.some((r) => r['dst-address'] === s)) {
      warnings.push(`${s} isn't on ${mine.name}'s interfaces or in its routes: check it's the right network.`);
    }
  }
  warnings.push(...farRouteWarnings(mine.name, theirs.subnets, live, own.comment));
  return w;
}

/**
 * The other end's networks, where this end already sends them elsewhere
 * (#605): on one of its own interfaces, or routed through another, as a
 * WireGuard tunnel to the same site. Their traffic can go that way instead
 * of through the tunnel. Ron's tunnel came up once the networks no longer
 * overlapped. The main table only, and never the tunnel's own routes or a
 * default route.
 */
export function farRouteWarnings(mineName: string, farSubnets: string[], live: Pick<IpsecLive, 'addresses' | 'routes'>, comment: string): string[] {
  const out: string[] = [];
  for (const s of farSubnets) {
    const far = parseCidr(s);
    if (!far) continue;
    const local = live.addresses.find((a) => !yes(a.disabled) && (a.comment ?? '') !== comment && !!parseCidr(a.address ?? '') && overlaps(parseCidr(a.address)!, far));
    if (local) {
      out.push(`${s} overlaps ${local.address} on ${mineName}'s ${local.interface}: traffic for it stays on ${mineName} instead of going through the tunnel. Use networks that don't overlap.`);
      continue;
    }
    const route = live.routes.find((r) => {
      const dst = parseCidr(r['dst-address'] ?? '');
      return !!dst && dst.prefix > 0 && overlaps(dst, far) && !yes(r.disabled) && !yes(r.connect) && (r.comment ?? '') !== comment
        && (!r['routing-table'] || r['routing-table'] === 'main');
    });
    if (route) {
      const gw = route['immediate-gw'] || route.gateway || '';
      const iface = /%(.+)$/.exec(gw)?.[1] ?? (/^[^\d.:]/.test(gw) ? gw : '');
      const via = iface ? `through ${iface}` : gw ? `via ${gw}` : 'with no gateway';
      out.push(`${mineName} already routes ${route['dst-address']} ${via}, which covers ${s}: its traffic can go that way instead of through the tunnel. Remove that route, or use networks that don't overlap.`);
    }
  }
  return out;
}

/**
 * One end's writes. `input` null removes the tunnel from it: everything it
 * owns, routes and firewall first.
 */
export function planIpsecEnd(name: string, input: IpsecTunnelInput | null, end: IpsecEndKey, live: IpsecLive): IpsecEndPlan {
  const warnings: string[] = [];
  const problems: string[] = [];
  const own = owned(name);
  const want = input && !problems.length ? wanted(input, end, live, own, warnings, problems) : [];

  const steps: IpsecStep[] = [];
  const removals: IpsecStep[] = [];
  const adds: IpsecStep[] = [];
  for (const menu of ORDER) {
    const m = MENUS[menu];
    const rows = (live[LIVE[menu]] as Row[] | null) ?? [];
    const have = new Map<string, Row>();
    for (const r of rows) {
      const k = m.own(r, own);
      if (k !== null && !have.has(k)) have.set(k, r);
      else if (k !== null) removals.push({ command: `${m.path}/remove`, params: { '.id': r['.id'] }, description: `Remove the duplicate ${m.label(r)}` });
    }
    const wantHere = want.filter((x) => x.menu === menu);
    for (const x of wantHere) {
      const cur = have.get(x.key);
      if (!cur) {
        const params: Row = { ...x.params, ...(x.secret ? { secret: x.secret } : {}) };
        if (x.placeBefore) params['place-before'] = x.placeBefore;
        if (menu === 'identity' && !x.secret) {
          problems.push(`Enter the pre-shared key: ${input![end].name} has no identity for ${x.key} yet.`);
          continue;
        }
        adds.push({ command: `${m.path}/add`, params, description: x.describe });
        continue;
      }
      const changed: Row = {};
      for (const [k, v] of Object.entries(x.params)) {
        if (!same(menu, k, v, cur[k])) changed[k] = v;
      }
      if (x.secret) changed.secret = x.secret;
      if (Object.keys(changed).length) {
        adds.push({ command: `${m.path}/set`, params: { '.id': cur['.id'], ...changed },
          description: `Update the ${m.label(cur)} (${Object.keys(changed).map((k) => (k === 'secret' ? 'pre-shared key' : k)).join(', ')})` });
      }
    }
    const keep = new Set(wantHere.map((x) => x.key));
    for (const [k, r] of have) {
      if (!keep.has(k)) removals.push({ command: `${m.path}/remove`, params: { '.id': r['.id'] }, description: `Remove the ${m.label(r)}` });
    }
  }
  // Removals in reverse order (routes before the interface they use), then the rest.
  const rank = (s: IpsecStep) => ORDER.findIndex((k) => s.command === `${MENUS[k].path}/remove`);
  removals.sort((x, y) => rank(y) - rank(x));
  steps.push(...removals, ...adds);
  return { steps, warnings, problems };
}

/** The end to configure first: one whose management address the other end's tunnel would take. */
export function applyOrder(input: IpsecTunnelInput, managementIp: Partial<Record<IpsecEndKey, string | null>>): { order: IpsecEndKey[]; warnings: string[] } {
  const warnings: string[] = [];
  const managed = (['a', 'b'] as IpsecEndKey[]).filter((e) => input[e].deviceId !== null);
  let first: IpsecEndKey | null = null;
  for (const e of managed) {
    const ip = managementIp[e];
    const n = ip ? ipToInt(ip) : null;
    if (n === null) continue;
    // Its own network: if MikroTik Manager is at the other site, the other end
    // sends MTM's traffic for it into the tunnel, which isn't up until this end has its half.
    const via = input[e].subnets.find((s) => contains(parseCidr(s)!, n));
    if (!via) continue;
    warnings.push(`MikroTik Manager reaches ${input[e].name} at ${ip}, in ${via}, which the tunnel carries. If MikroTik Manager is at the other site, it reaches ${input[e].name} through the tunnel once it is up, so ${input[e].name} is set up first.`);
    first = first ?? e;
  }
  const order = first ? [first, ...managed.filter((e) => e !== first)] : managed;
  return { order, warnings };
}
