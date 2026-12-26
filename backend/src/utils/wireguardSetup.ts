/**
 * Site-to-site WireGuard (#626, from Ron): two routers joined by a WireGuard
 * tunnel of their own, in the spirit of the IPsec one (#469). Pure, so it is
 * tested without a device: the route reads each end, this plans its writes.
 *
 * One tunnel joins two routers, each on its own interface `wg-<name>`, so a
 * hub with several spokes has one interface per spoke (Ron's choice). The
 * link subnet, a /30 or /31 the user types, gives each end its address: the
 * first site takes the first, the second site the second.
 *
 * Who connects: an end with an address the other can reach listens; an end
 * without one (behind NAT) connects to it, with a keepalive so its NAT keeps
 * the mapping. When both have one, both know each other's endpoint.
 *
 * Routing: static routes to the other end's networks through the far end's
 * link address, or OSPF on the new interface (point-to-point) where the router
 * already runs it. With OSPF a peer allows any address: the routes it learns
 * decide what goes through, and with one peer per interface that's safe.
 *
 * Keys: MikroMan makes each end's key pair, sends the private key
 * with the interface it adds, and keeps only the public keys. Until the
 * second end has been set up, its private key is kept encrypted, then dropped.
 *
 * Everything it makes is the interface `wg-<name>` or commented
 * `mtm wireguard <name>`, so running it again updates the same items and
 * removing the tunnel finds them all.
 */
import { generateKeyPairSync } from 'crypto';
import { cidrText, ipToInt, parseCidr } from './ipv4Renumber';
import { farRouteWarnings, isPeerAddress, linkHosts } from './ipsecSetup';

type Row = Record<string, string>;

export type WgEndKey = 'a' | 'b';
export type WgRouting = 'static' | 'ospf';
export const WG_ENDS: WgEndKey[] = ['a', 'b'];
export const MAX_SUBNETS = 16;
export const DEFAULT_PORT = 13231;
const KEEPALIVE = '25s';

export interface WgEndInput {
  deviceId: number;
  /** The device's name, filled in from MTM. */
  name: string;
  /** Its networks the other end reaches through the tunnel (static routes); may be none. */
  subnets: string[];
  /** Where the other end reaches it: an IPv4 address or a DNS name. Empty: behind NAT, it connects out. */
  address: string;
  /** Its interface's listen port. */
  port: number;
}

export interface WgTunnelInput {
  name: string;
  a: WgEndInput;
  b: WgEndInput;
  /** The link's own subnet, a /30 or /31. */
  link: string;
  routing: WgRouting;
}

/** What one end has now. An OSPF menu is null where the device can't be read for it. */
export interface WgLive {
  interfaces: Row[];
  peers: Row[];
  addresses: Row[];
  filter: Row[];
  nat: Row[];
  routes: Row[];
  ospfInstances: Row[] | null;
  ospfAreas: Row[] | null;
  ospfTemplates: Row[] | null;
}

export interface WgStep { command: string; params: Row; description: string }
export interface WgEndPlan { steps: WgStep[]; warnings: string[]; problems: string[] }

export const wgInterface = (name: string) => `wg-${name}`;
export const wgComment = (name: string) => `mtm wireguard ${name}`;
const other = (e: WgEndKey): WgEndKey => (e === 'a' ? 'b' : 'a');
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

/** A key pair as WireGuard writes them: 32 bytes each, base64. */
export function wgKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return {
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('base64'),
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
  };
}

/** Each end's address on the link: the first site the first, the second site the second. */
export function wgLinkHosts(link: string): Record<WgEndKey, string> & { prefix: number } {
  const h = linkHosts(link)!;
  return { a: h.a, b: h.b, prefix: h.prefix };
}

/** Checks a request as the UI does. `existing` is the stored tunnel when editing it: its name stays. */
export function parseWgTunnel(body: unknown, existing?: { name: string } | null): { input: WgTunnelInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = existing?.name ?? (typeof b.name === 'string' ? b.name.trim().toLowerCase() : '');
  if (!/^[a-z0-9][a-z0-9-]{0,19}$/.test(name)) return { error: 'Name the tunnel with up to 20 lowercase letters, digits and dashes, e.g. "branch-2".' };

  const end = (raw: unknown, label: string): WgEndInput | string => {
    const e = (raw ?? {}) as Record<string, unknown>;
    const deviceId = Number(e.deviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) return `Choose the device for ${label}.`;
    const list = Array.isArray(e.subnets) ? e.subnets : [];
    if (list.length > MAX_SUBNETS) return `At most ${MAX_SUBNETS} networks for ${label}.`;
    const subnets: string[] = [];
    for (const s of list) {
      const c = typeof s === 'string' && /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(s.trim()) ? parseCidr(s) : null;
      if (!c) return `${String(s)} isn't a network (${label}): write it as 10.1.0.0/24.`;
      if (c.prefix < 8) return `${cidrText(c)} is too wide for a tunnel network (${label}).`;
      const text = cidrText(c);
      if (!subnets.includes(text)) subnets.push(text);
    }
    const address = typeof e.address === 'string' ? e.address.trim().toLowerCase() : '';
    if (address && !isPeerAddress(address)) return `Enter where the other end reaches ${label} as an IPv4 address or a DNS name, or leave it empty when it's behind NAT.`;
    const port = e.port === undefined || e.port === null || e.port === '' ? DEFAULT_PORT : Number(e.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return `The listen port is 1 to 65535 (${label}).`;
    return { deviceId, name: typeof e.name === 'string' ? e.name.trim().slice(0, 64) : '', subnets, address, port };
  };
  const a = end(b.a, 'the first site');
  if (typeof a === 'string') return { error: a };
  const bEnd = end(b.b, 'the second site');
  if (typeof bEnd === 'string') return { error: bEnd };
  if (a.deviceId === bEnd.deviceId) return { error: 'Choose two different devices.' };
  if (!a.address && !bEnd.address) {
    return { error: 'One end needs an address the other can reach: with both behind NAT, neither can start the tunnel.' };
  }
  for (const x of a.subnets) {
    for (const y of bEnd.subnets) {
      const cx = parseCidr(x)!; const cy = parseCidr(y)!;
      if (overlaps(cx, cy)) return { error: `${x} and ${y} overlap: the two sites need different networks.` };
    }
  }
  const linkText = typeof b.link === 'string' ? b.link.trim() : '';
  if (!linkHosts(linkText)) return { error: 'Enter the link subnet as a /30 or /31, e.g. 172.31.254.0/30.' };
  const link = cidrText(parseCidr(linkText)!);
  for (const s of [...a.subnets, ...bEnd.subnets]) {
    if (overlaps(parseCidr(link)!, parseCidr(s)!)) return { error: `The link subnet ${link} overlaps ${s}.` };
  }
  const routing: WgRouting = b.routing === 'ospf' ? 'ospf' : 'static';
  return { input: { name, a, b: bEnd, link, routing } };
}

function overlaps(x: { base: number; prefix: number }, y: { base: number; prefix: number }): boolean {
  const p = Math.min(x.prefix, y.prefix);
  const mask = p === 0 ? 0 : (~0 << (32 - p)) >>> 0;
  return ((x.base & mask) >>> 0) === ((y.base & mask) >>> 0);
}

/** What a locked tunnel lets change (#626): only what its peers allow, the networks. */
export function lockedChange(stored: WgTunnelInput, next: WgTunnelInput): string | null {
  const same = (x: WgEndInput, y: WgEndInput) => x.deviceId === y.deviceId && x.address === y.address && x.port === y.port;
  if (stored.link !== next.link || stored.routing !== next.routing || !same(stored.a, next.a) || !same(stored.b, next.b)) {
    return 'This tunnel is locked: only its networks (what its peers allow) can change.';
  }
  return null;
}

// ─── One end's writes ─────────────────────────────────────────────────────────

type MenuKey = 'iface' | 'address' | 'peer' | 'filter' | 'nat' | 'ospf' | 'route';
interface Menu { path: string; live: keyof WgLive; label: (r: Row) => string }
const MENUS: Record<MenuKey, Menu> = {
  iface: { path: '/interface/wireguard', live: 'interfaces', label: (r) => `WireGuard interface ${r.name}` },
  address: { path: '/ip/address', live: 'addresses', label: (r) => `address ${r.address} on ${r.interface}` },
  peer: { path: '/interface/wireguard/peers', live: 'peers', label: (r) => `peer on ${r.interface}` },
  filter: { path: '/ip/firewall/filter', live: 'filter', label: (r) => `firewall rule "${r.comment}"` },
  nat: { path: '/ip/firewall/nat', live: 'nat', label: (r) => `NAT rule "${r.comment}"` },
  ospf: { path: '/routing/ospf/interface-template', live: 'ospfTemplates', label: (r) => `OSPF interface template for ${r.interfaces}` },
  route: { path: '/ip/route', live: 'routes', label: (r) => `route to ${r['dst-address']} via ${r.gateway}` },
};
/** Adds go in this order; removals go in reverse. */
const ORDER: MenuKey[] = ['iface', 'address', 'peer', 'filter', 'nat', 'ospf', 'route'];
/** The menus whose writes may come from a plan, for the device writer. */
export const WG_WRITE_PATHS = new Set(Object.values(MENUS).map((m) => m.path));

/** This tunnel's item in a menu: its key; null for anything else. */
function ownKey(menu: MenuKey, r: Row, name: string): string | null {
  const comment = wgComment(name);
  if (yes(r.dynamic)) return null;
  switch (menu) {
    case 'iface': return r.name === wgInterface(name) ? r.name : null;
    case 'peer': return r.comment === comment ? 'peer' : null;
    case 'address': return r.comment === comment ? `${r.interface}|${r.address}` : null;
    case 'ospf': return r.comment === comment ? 'ospf' : null;
    case 'route': return r.comment === comment ? `${r['dst-address']}|${r.gateway}` : null;
    case 'filter': case 'nat': return (r.comment ?? '').startsWith(`${comment}: `) ? r.comment : null;
  }
}

/** Allowed addresses as a set, however RouterOS prints them. */
const addrSet = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => (s.includes('/') ? s : `${s}/32`)).sort().join(',');

/** Values RouterOS prints differently from how they are set. */
function same(k: string, want: string, have: string | undefined): boolean {
  const h = have ?? '';
  if (want === h) return true;
  if (k === 'allowed-address') return addrSet(want) === addrSet(h);
  if (k === 'persistent-keepalive') return seconds(want) === seconds(h);
  if (k === 'listen-port' || k === 'endpoint-port') return Number(want || 0) === Number(h || 0);
  return false;
}

/** A RouterOS duration ("25s", "00:00:25", "1m5s") in seconds; empty is 0. */
function seconds(v: string): number {
  const t = v.trim();
  if (!t) return 0;
  const hms = /^(\d+):(\d+):(\d+)$/.exec(t);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  let n = 0;
  for (const [, x, u] of t.matchAll(/(\d+)([wdhms])/g)) n += Number(x) * ({ w: 604800, d: 86400, h: 3600, m: 60, s: 1 } as Record<string, number>)[u];
  return n;
}

/** The input chain's first drop or reject: our accept rules go before it. */
function firstDrop(filter: Row[]): Row | undefined {
  return filter.find((r) => r.chain === 'input' && !yes(r.disabled) && !yes(r.dynamic) && (r.action === 'drop' || r.action === 'reject'));
}

/** A source NAT rule with no out-interface would rewrite the tunnel's traffic too. */
function natInTheWay(nat: Row[], comment: string): Row | undefined {
  return nat.find((r) => r.chain === 'srcnat' && !yes(r.disabled) && !yes(r.dynamic) && ['masquerade', 'src-nat', 'netmap', 'same'].includes(r.action)
    && !r['out-interface'] && !r['out-interface-list'] && !(r.comment ?? '').startsWith(comment));
}

/** The OSPF area the interface joins: the only one, or the backbone. */
function ospfArea(live: WgLive): { area?: string; problem?: string } {
  const instances = (live.ospfInstances ?? []).filter((r) => !yes(r.disabled));
  if (!instances.length) return { problem: 'doesn\'t run OSPF. Set it up under Routing → OSPF first, or use static routes.' };
  const areas = (live.ospfAreas ?? []).filter((r) => !yes(r.disabled));
  if (areas.length === 1) return { area: areas[0].name };
  const backbone = areas.find((r) => r['area-id'] === '0.0.0.0');
  if (backbone) return { area: backbone.name };
  return { problem: areas.length ? 'has several OSPF areas and no backbone (0.0.0.0) to join. Use static routes, or add the interface to an area by hand.' : 'has no OSPF area to join.' };
}

interface Want { menu: MenuKey; key: string; params: Row; describe: string; placeBefore?: string; secret?: Row }

/** What this end should have. `keys.own` is the private key for an interface that isn't there yet. */
function wanted(input: WgTunnelInput, end: WgEndKey, live: WgLive, keys: { own: string | null; farPublic: string | null }, warnings: string[], problems: string[]): Want[] {
  const { name } = input;
  const iface = wgInterface(name);
  const comment = wgComment(name);
  const mine = input[end];
  const theirs = input[other(end)];
  const hosts = wgLinkHosts(input.link);
  const w: Want[] = [];

  const ifaceThere = live.interfaces.some((r) => r.name === iface);
  if (!ifaceThere && !keys.own) problems.push(`No key for ${mine.name}'s new interface.`);
  w.push({ menu: 'iface', key: iface, describe: `Add the WireGuard interface ${iface}, listening on UDP ${mine.port}`,
    params: { name: iface, 'listen-port': String(mine.port), comment },
    secret: !ifaceThere && keys.own ? { 'private-key': keys.own } : undefined });
  w.push({ menu: 'address', key: `${iface}|${hosts[end]}/${hosts.prefix}`, describe: `Add ${hosts[end]}/${hosts.prefix} to ${iface}`,
    params: { address: `${hosts[end]}/${hosts.prefix}`, interface: iface, comment } });

  const allowed = input.routing === 'ospf' ? '0.0.0.0/0' : [`${hosts[other(end)]}/32`, ...theirs.subnets].join(',');
  const peer: Row = {
    interface: iface, 'public-key': keys.farPublic ?? '', 'allowed-address': allowed, comment,
    'endpoint-address': theirs.address, 'endpoint-port': theirs.address ? String(theirs.port) : '',
    'persistent-keepalive': mine.address ? '' : KEEPALIVE,
  };
  if (!keys.farPublic) problems.push(`${theirs.name}'s public key isn't known yet: set up ${theirs.name} first, or show the plan again.`);
  w.push({ menu: 'peer', key: 'peer', describe: theirs.address
    ? `Add ${theirs.name} as the peer on ${iface}, at ${theirs.address}:${theirs.port}${mine.address ? '' : `, with a ${KEEPALIVE} keepalive`}`
    : `Add ${theirs.name} as the peer on ${iface}; it connects from behind NAT`,
  params: peer });

  const drop = firstDrop(live.filter);
  if (drop && mine.address) {
    w.push({ menu: 'filter', key: `${comment}: WireGuard`, describe: `Accept WireGuard (UDP ${mine.port}) before the input chain's first drop`, placeBefore: drop['.id'],
      params: { chain: 'input', action: 'accept', protocol: 'udp', 'dst-port': String(mine.port), comment: `${comment}: WireGuard` } });
  }
  const nat = natInTheWay(live.nat, comment);
  if (nat) {
    w.push({ menu: 'nat', key: `${comment}: no NAT`, describe: `Leave the tunnel's traffic out of source NAT (before "${nat.comment || nat.action}")`, placeBefore: nat['.id'],
      params: { chain: 'srcnat', action: 'accept', 'out-interface': iface, comment: `${comment}: no NAT` } });
  }

  if (input.routing === 'ospf') {
    const { area, problem } = ospfArea(live);
    if (problem) problems.push(`${mine.name} ${problem}`);
    else {
      w.push({ menu: 'ospf', key: 'ospf', describe: `Run OSPF on ${iface}, point-to-point, in the area ${area}`,
        params: { interfaces: iface, area: area!, type: 'ptp', comment } });
      if (drop) {
        w.push({ menu: 'filter', key: `${comment}: OSPF`, describe: `Accept OSPF on ${iface} before the input chain's first drop`, placeBefore: drop['.id'],
          params: { chain: 'input', action: 'accept', protocol: 'ospf', 'in-interface': iface, comment: `${comment}: OSPF` } });
      }
    }
  } else {
    for (const s of theirs.subnets) {
      w.push({ menu: 'route', key: `${s}|${hosts[other(end)]}`, describe: `Route ${s} through the tunnel, via ${hosts[other(end)]}`,
        params: { 'dst-address': s, gateway: hosts[other(end)], comment } });
    }
    warnings.push(...farRouteWarnings(mine.name, theirs.subnets, live, comment));
  }

  // The link subnet shouldn't be on the device already.
  const link = parseCidr(input.link)!;
  const clash = live.addresses.find((r) => r.comment !== comment && !yes(r.disabled) && !!parseCidr(r.address ?? '') && overlaps(parseCidr(r.address)!, link));
  if (clash) problems.push(`The link subnet ${input.link} overlaps ${clash.address} on ${mine.name}'s ${clash.interface}. Choose another.`);
  const port = live.interfaces.find((r) => r.name !== iface && Number(r['listen-port']) === mine.port);
  if (port) problems.push(`${mine.name}'s ${port.name} already listens on UDP ${mine.port}. Choose another port.`);
  return w;
}

/**
 * One end's writes. `input` null removes the tunnel from it: everything it
 * owns, routes and firewall first.
 */
export function planWgEnd(name: string, input: WgTunnelInput | null, end: WgEndKey, live: WgLive,
  keys: { own: string | null; farPublic: string | null } = { own: null, farPublic: null },
  /** MikroMan has this end down as set up, so the interface is ours whatever its comment says now. */
  known = false): WgEndPlan {
  const warnings: string[] = [];
  const problems: string[] = [];
  const want = input ? wanted(input, end, live, keys, warnings, problems) : [];
  // Found by name alone, somebody's own interface was changed by the setup and
  // deleted by Remove, with its private key and its peers.
  const foreign = !known && live.interfaces.some((r) => r.name === wgInterface(name) && r.comment !== wgComment(name));
  if (foreign) problems.push(`${input ? `${input[end].name} already` : 'It'} has a WireGuard interface ${wgInterface(name)} that MikroMan didn't make. Choose another name for the tunnel, or rename that interface first.`);

  const removals: WgStep[] = [];
  const adds: WgStep[] = [];
  for (const menu of ORDER) {
    const m = MENUS[menu];
    const rows = (live[m.live] as Row[] | null) ?? [];
    const have = new Map<string, Row>();
    for (const r of rows) {
      const k = menu === 'iface' && foreign ? null : ownKey(menu, r, name);
      if (k !== null && !have.has(k)) have.set(k, r);
      else if (k !== null) removals.push({ command: `${m.path}/remove`, params: { '.id': r['.id'] }, description: `Remove the duplicate ${m.label(r)}` });
    }
    const wantHere = want.filter((x) => x.menu === menu);
    for (const x of wantHere) {
      const cur = have.get(x.key);
      if (!cur) {
        const params: Row = { ...x.params, ...(x.secret ?? {}) };
        // An empty value is RouterOS's default: leave it out of an add.
        for (const k of Object.keys(params)) if (params[k] === '') delete params[k];
        if (x.placeBefore) params['place-before'] = x.placeBefore;
        adds.push({ command: `${m.path}/add`, params, description: x.describe });
        continue;
      }
      const changed: Row = {};
      for (const [k, v] of Object.entries(x.params)) if (!same(k, v, cur[k])) changed[k] = v;
      if (Object.keys(changed).length) {
        adds.push({ command: `${m.path}/set`, params: { '.id': cur['.id'], ...changed },
          description: `Update the ${m.label(cur)} (${Object.keys(changed).join(', ')})` });
      }
    }
    const keep = new Set(wantHere.map((x) => x.key));
    for (const [k, r] of have) {
      if (!keep.has(k)) removals.push({ command: `${m.path}/remove`, params: { '.id': r['.id'] }, description: `Remove the ${m.label(r)}` });
    }
  }
  const rank = (s: WgStep) => ORDER.findIndex((k) => s.command === `${MENUS[k].path}/remove`);
  removals.sort((x, y) => rank(y) - rank(x));
  return { steps: [...removals, ...adds], warnings, problems };
}

/** The public key of this tunnel's interface on a device, where it's there. */
export function livePublicKey(name: string, live: Pick<WgLive, 'interfaces'>): string | null {
  return live.interfaces.find((r) => r.name === wgInterface(name))?.['public-key'] || null;
}

/** Warnings about the tunnel as a whole. */
export function wgTunnelWarnings(input: WgTunnelInput): string[] {
  const out: string[] = [];
  for (const e of WG_ENDS) {
    const mine = input[e];
    const ip = ipToInt(mine.address) !== null && mine.address.split('.').length === 4 ? mine.address : null;
    if (ip && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)) {
      out.push(`${mine.name} is reached at ${ip}, a private address: the other end has to reach it there, so it works across a private network or VPN, not over the internet. Leave it empty if ${mine.name} is behind NAT.`);
    }
  }
  if (!input.a.address || !input.b.address) {
    const nat = !input.a.address ? input.a : input.b;
    const host = !input.a.address ? input.b : input.a;
    out.push(`${nat.name} has no address the other end can reach, so it connects to ${host.name} and keeps the connection open every ${KEEPALIVE}. ${host.name} accepts it on UDP ${host.port}: forward that port to it if it's behind a router of its own.`);
  }
  return out;
}
