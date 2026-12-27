/**
 * WAN failover (#654): a main uplink (fiber, an ISP router) and a backup
 * (LTE, built in or an LTE unit on an Ethernet port) on one router. Pure, so
 * it is tested without a device: the route reads the router, this plans the
 * writes, and reads which uplink is in use from the route table.
 *
 * What it writes, RouterOS 7 (help.mikrotik.com, "Failover (WAN Backup)"):
 *
 *   /ip route add dst-address=<probe>/32 gateway=<main gateway> scope=10
 *   /ip route add dst-address=0.0.0.0/0 gateway=<probe> check-gateway=ping target-scope=11 distance=1
 *   /ip route add dst-address=0.0.0.0/0 gateway=<backup gateway> distance=10
 *   /ip firewall nat add chain=srcnat out-interface=<backup> action=masquerade   (when nothing masquerades it yet)
 *   /interface list member add list=WAN interface=<main|backup>                 (when not in it yet)
 *
 * The default route via the probe is recursive: its gateway is resolved
 * through the probe's host route, which is only usable while the main link is
 * (scope 10 <= target-scope 11), and check-gateway=ping keeps it only while the
 * probe answers. So the router moves to the backup when the ISP fails further
 * away, not only when the cable is pulled. A second probe gets a second
 * recursive route at distance 2, so one probe going quiet isn't a failover.
 *
 * Existing static default routes through either uplink are switched off (and
 * remembered, so Remove switches them back on): left on, a plain default
 * route via the main gateway would stay in use whenever the link is up.
 * A main uplink that takes its gateway from DHCP is refused, with the reason.
 *
 * Everything MTM writes carries a `mtm wan-failover …` comment, so it can be
 * found, edited and removed again.
 */
import { ipToInt, parseCidr, contains } from './ipv4Renumber';

type Row = Record<string, string>;

export const WF_TAG = 'mtm wan-failover';
export const WF_COMMENT = {
  probe: `${WF_TAG} probe`,
  main: `${WF_TAG} main`,
  backup: `${WF_TAG} backup`,
  nat: `${WF_TAG} nat`,
  list: `${WF_TAG} wan-list`,
} as const;
export const WF_COMMENTS: string[] = Object.values(WF_COMMENT);
export const WAN_LIST = 'WAN';
export const DEFAULT_BACKUP_DISTANCE = 10;
export const MAX_PROBES = 2;

/** The menus and verbs a failover plan may write; anything else is refused. */
export const WF_WRITE_COMMANDS = new Set([
  '/ip/route/add', '/ip/route/set', '/ip/route/remove',
  '/ip/firewall/nat/add', '/ip/firewall/nat/set', '/ip/firewall/nat/remove',
  '/interface/list/add', '/interface/list/remove',
  '/interface/list/member/add', '/interface/list/member/remove',
]);

export interface WfInput {
  mainInterface: string;
  /** The main uplink's next hop, or '' to use the interface (PPPoE, LTE: point-to-point links). */
  mainGateway: string;
  backupInterface: string;
  /** The backup's next hop, or '' to use the interface. */
  backupGateway: string;
  /** One or two addresses beyond the ISP that answer ping. */
  probes: string[];
  /** The backup default route's distance; above the main routes' (1, 2). */
  backupDistance: number;
}

/** A route MTM switched off on setup, put back on removal. */
export interface WfDisabledRoute { id: string; gateway: string; distance: string }

/** What the router has now, as DeviceCollector.readWanFailover reads it. */
export interface WfLive {
  rosMajor: number;
  interfaces: Row[];
  addresses: Row[];
  /** Default routes (any table), MTM's own routes and routes to the probes. */
  routes: Row[];
  dhcpClients: Row[];
  pppoeClients: Row[];
  /** The srcnat chain. */
  nat: Row[];
  lists: Row[];
  members: Row[];
  bridgePorts: Row[];
  dnsServers: string[];
}

export interface WfStep { command: string; params: Row; description: string }
export interface WfPlan {
  steps: WfStep[];
  warnings: string[];
  problems: string[];
  /** Routes this plan switches off, to remember for removal. */
  disables: WfDisabledRoute[];
}

const yes = (v: string | undefined) => v === 'true' || v === 'yes';
const IFACE_NAME = /^[^\p{Cc}"\\$;]{1,64}$/u;

/** A host address a route can point at: not 0.0.0.0, loopback, link-local, multicast or broadcast. */
export function isHostIpv4(s: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return false;
  const n = ipToInt(s);
  if (n === null) return false;
  const first = n >>> 24;
  if (first === 0 || first === 127 || first >= 224) return false;
  if ((n >>> 16) === 0xa9fe) return false; // 169.254/16
  return true;
}

/** Checks a request as the form does: shape only, nothing read from the router. */
export function parseWanFailover(body: unknown): { input: WfInput } | { error: string; field: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const mainInterface = str(b.mainInterface);
  const backupInterface = str(b.backupInterface);
  const mainGateway = str(b.mainGateway);
  const backupGateway = str(b.backupGateway);
  if (!mainInterface) return { error: 'Choose the main uplink\'s interface.', field: 'mainInterface' };
  if (!IFACE_NAME.test(mainInterface)) return { error: 'That interface name isn\'t valid.', field: 'mainInterface' };
  if (!backupInterface) return { error: 'Choose the backup uplink\'s interface.', field: 'backupInterface' };
  if (!IFACE_NAME.test(backupInterface)) return { error: 'That interface name isn\'t valid.', field: 'backupInterface' };
  if (mainInterface === backupInterface) return { error: 'The main and backup uplinks must be different interfaces.', field: 'backupInterface' };
  if (mainGateway && !isHostIpv4(mainGateway)) return { error: `${mainGateway} isn't a gateway address: write it as 192.0.2.1, or leave it empty to use the interface.`, field: 'mainGateway' };
  if (backupGateway && !isHostIpv4(backupGateway)) return { error: `${backupGateway} isn't a gateway address: write it as 192.0.2.1, or leave it empty to use the interface.`, field: 'backupGateway' };
  if (mainGateway && mainGateway === backupGateway) return { error: 'The main and backup gateways must be different.', field: 'backupGateway' };

  const rawProbes = Array.isArray(b.probes) ? b.probes : [];
  const probes = rawProbes.map(str).filter(Boolean);
  if (probes.length === 0) return { error: 'Enter at least one probe address.', field: 'probes' };
  if (probes.length > MAX_PROBES) return { error: `At most ${MAX_PROBES} probe addresses.`, field: 'probes' };
  for (const p of probes) {
    if (!isHostIpv4(p)) return { error: `${p} isn't an address the router can ping: use a public address such as 1.1.1.1.`, field: 'probes' };
    if (p === mainGateway || p === backupGateway) return { error: `${p} is a gateway. A probe must be further away, or a dead ISP behind a live gateway goes unnoticed.`, field: 'probes' };
  }
  if (new Set(probes).size !== probes.length) return { error: 'The two probe addresses must be different.', field: 'probes' };

  const rawDistance = b.backupDistance;
  const backupDistance = rawDistance === undefined || rawDistance === null || rawDistance === '' ? DEFAULT_BACKUP_DISTANCE : Number(rawDistance);
  if (!Number.isInteger(backupDistance) || backupDistance <= probes.length || backupDistance > 250) {
    return { error: `The backup route's distance must be a whole number from ${probes.length + 1} to 250, above the main routes'.`, field: 'backupDistance' };
  }
  return { input: { mainInterface, mainGateway, backupInterface, backupGateway, probes, backupDistance } };
}

/** The gateway a route is written with for an uplink: its next hop, or the interface. */
const gatewayOf = (iface: string, gw: string) => gw || iface;

/** Strips "%iface" and "@table" from a gateway as RouterOS prints it. */
function bareGateway(g: string): string {
  return g.split(',')[0].trim().split('%')[0].split('@')[0];
}

/**
 * The interface a route leaves by, from what RouterOS prints: the part after
 * `%` in immediate-gw (192.0.2.1%ether1), an interface given as the gateway,
 * or the interface whose subnet holds an address gateway. Null when unknown.
 */
export function routeInterface(route: Row, addresses: Row[] = []): string | null {
  const ig = String(route['immediate-gw'] ?? '').split(',')[0].trim();
  if (ig.includes('%')) return ig.slice(ig.indexOf('%') + 1) || null;
  if (ig && ipToInt(ig) === null) return ig;
  const raw = String(route.gateway ?? '').split(',')[0].trim();
  if (raw.includes('%')) return raw.slice(raw.indexOf('%') + 1).split('@')[0] || null;
  const gw = bareGateway(raw);
  if (!gw) return null;
  const n = ipToInt(gw);
  if (n === null) return gw;
  for (const a of addresses) {
    if (yes(a.disabled) || yes(a.invalid)) continue;
    const c = parseCidr(String(a.address ?? ''));
    if (c && c.prefix < 32 && contains(c, n)) return String(a['actual-interface'] || a.interface || '') || null;
  }
  return null;
}

const isDefault = (r: Row) => r['dst-address'] === '0.0.0.0/0';
const inMain = (r: Row) => !r['routing-table'] || r['routing-table'] === 'main';
const tagged = (r: Row, c: string) => r.comment === c;
const isMtm = (r: Row) => WF_COMMENTS.includes(String(r.comment ?? ''));

/** True when RouterOS can use the interface itself as a next hop (no ARP on the far side needed). */
export function pointToPoint(type: string | undefined, name: string): boolean {
  const t = String(type ?? '');
  return /^(pppoe-out|pptp-out|l2tp-out|sstp-out|ovpn-out|ppp-out|lte|wg|wireguard|gre|ipip|6to4)/.test(t)
    || (!t && /^(pppoe|lte|wg|l2tp|sstp|ovpn|pptp)/.test(name));
}

/** Which uplink a router is on now. `other`: a default route through neither; `none`: no default route in use. */
export type UplinkState = 'main' | 'backup' | 'none' | 'other';

/**
 * Reads the active uplink from the default routes in the main table: the one
 * in use is active with the lowest distance. MTM's own routes say which they
 * are by their comment; any other (an LTE APN's dynamic route) by the
 * interface it leaves through.
 */
export function activeUplink(
  routes: Row[],
  cfg: { mainInterface: string; backupInterface: string; mainGateway?: string; backupGateway?: string },
  addresses: Row[] = [],
): { state: UplinkState; route: Row | null } {
  const active = routes
    .filter((r) => r && isDefault(r) && inMain(r) && yes(r.active) && !yes(r.disabled))
    .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));
  const r = active[0];
  if (!r) return { state: 'none', route: null };
  if (tagged(r, WF_COMMENT.main)) return { state: 'main', route: r };
  if (tagged(r, WF_COMMENT.backup)) return { state: 'backup', route: r };
  const iface = routeInterface(r, addresses);
  const gw = bareGateway(String(r.gateway ?? ''));
  if (iface === cfg.mainInterface || (cfg.mainGateway && gw === cfg.mainGateway)) return { state: 'main', route: r };
  if (iface === cfg.backupInterface || (cfg.backupGateway && gw === cfg.backupGateway)) return { state: 'backup', route: r };
  return { state: 'other', route: r };
}

/**
 * The alert a new reading raises. `uplink` is the last uplink seen (main or
 * backup); a reading of none or other leaves it as it was, so main, then no
 * route for a moment, then main again isn't a recovery.
 */
export function uplinkTransition(prev: 'main' | 'backup' | null, state: UplinkState): { uplink: 'main' | 'backup' | null; event: 'wan_failover' | 'wan_recovered' | null } {
  if (state === 'backup') return { uplink: 'backup', event: prev === 'backup' ? null : 'wan_failover' };
  if (state === 'main') return { uplink: 'main', event: prev === 'backup' ? 'wan_recovered' : null };
  return { uplink: prev, event: null };
}

function subnetsOf(iface: string, addresses: Row[]) {
  return addresses
    .filter((a) => (a['actual-interface'] || a.interface) === iface && !yes(a.disabled) && !yes(a.invalid))
    .map((a) => ({ text: String(a.address ?? ''), cidr: parseCidr(String(a.address ?? '')) }))
    .filter((a): a is { text: string; cidr: NonNullable<ReturnType<typeof parseCidr>> } => !!a.cidr);
}

/** Problems with one uplink as the router has it. */
function uplinkProblems(role: 'main' | 'backup', iface: string, gw: string, live: WfLive): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  const label = role === 'main' ? 'main uplink' : 'backup uplink';
  const it = live.interfaces.find((i) => i.name === iface);
  if (!it) { problems.push(`There's no interface ${iface} on this router.`); return { problems, warnings }; }
  if (yes(it.disabled)) warnings.push(`${iface} is disabled, so the ${label} can't carry traffic until it's enabled.`);
  const port = live.bridgePorts.find((p) => p.interface === iface && !yes(p.disabled));
  if (port) problems.push(`${iface} is a port of the bridge ${port.bridge}. An uplink needs its own interface: take it off the bridge first.`);
  const nets = subnetsOf(iface, live.addresses);
  if (gw) {
    const n = ipToInt(gw)!;
    if (nets.length && !nets.some((s) => s.cidr.prefix < 32 && contains(s.cidr, n))) {
      problems.push(`${gw} isn't on ${iface}'s network (${nets.map((s) => s.text).join(', ')}). Enter the next hop on that link.`);
    } else if (!nets.length) {
      (role === 'main' ? problems : warnings).push(role === 'main'
        ? `${iface} has no IPv4 address, so ${gw} can't be reached through it.`
        : `${iface} has no IPv4 address right now; the backup route stays unused until it gets one.`);
    }
    if (nets.some((s) => s.text.split('/')[0] === gw)) problems.push(`${gw} is the router's own address on ${iface}, not its gateway.`);
  } else if (!pointToPoint(it.type, iface)) {
    problems.push(`${iface} is an Ethernet-type interface: enter the gateway's address. Only a point-to-point link (PPPoE, LTE, a tunnel) can be used as the gateway itself.`);
  }
  return { problems, warnings };
}

/**
 * Plan the writes that take the router from what it has now to `input`.
 * Running it again with the same input plans nothing; with a changed one
 * (Edit) it changes MTM's own items in place and removes those no longer
 * needed. Routes an earlier run switched off are already off, so they
 * aren't planned again; the route keeps them on record.
 */
export function planWanFailover(input: WfInput, live: WfLive): WfPlan {
  const steps: WfStep[] = [];
  const warnings: string[] = [];
  const problems: string[] = [];
  const disables: WfDisabledRoute[] = [];

  if (live.rosMajor < 7) {
    problems.push('WAN failover setup needs RouterOS 7: route scopes and check-gateway behave differently on RouterOS 6.');
    return { steps, warnings, problems, disables };
  }

  for (const [role, iface, gw] of [['main', input.mainInterface, input.mainGateway], ['backup', input.backupInterface, input.backupGateway]] as const) {
    const r = uplinkProblems(role, iface, gw, live);
    problems.push(...r.problems);
    warnings.push(...r.warnings);
  }

  // A gateway learned by DHCP can change, and the client's own default route would bypass the probe.
  const mainDhcp = live.dhcpClients.find((c) => c.interface === input.mainInterface && !yes(c.disabled));
  if (mainDhcp) {
    problems.push(`${input.mainInterface} gets its address and gateway by DHCP. Failover needs a fixed gateway for its probe routes, `
      + `and the DHCP client's own default route would keep traffic on ${input.mainInterface} whenever the cable is up. `
      + `Give ${input.mainInterface} a static address and gateway (most ISP routers can hand out a fixed one), then set up failover.`);
  }
  const mainPppoe = live.pppoeClients.find((c) => c.name === input.mainInterface && !yes(c.disabled));
  if (mainPppoe && yes(mainPppoe['add-default-route']) && (Number(mainPppoe['default-route-distance']) || 1) <= input.backupDistance) {
    problems.push(`The PPPoE client ${input.mainInterface} adds its own default route (distance ${mainPppoe['default-route-distance'] || 1}), which stays in use `
      + `while the PPPoE session is up, even when the ISP fails further away. Set its default route distance above ${input.backupDistance} `
      + `(20, say) in the PPPoE client, then set up failover; its route then waits behind the backup as a last resort.`);
  }

  const mainCount = input.probes.length;
  const allNets = live.addresses.filter((a) => !yes(a.disabled)).map((a) => parseCidr(String(a.address ?? ''))).filter((c): c is NonNullable<typeof c> => !!c && c.prefix < 32);
  for (const p of input.probes) {
    const n = ipToInt(p)!;
    if (allNets.some((c) => contains(c, n))) problems.push(`${p} is on a network the router is directly connected to. A probe must be beyond the ISP.`);
    const other = live.routes.find((r) => r['dst-address'] === `${p}/32` && inMain(r) && !isMtm(r) && !yes(r.dynamic));
    if (other) problems.push(`There's already a route to ${p}/32 (via ${other.gateway || '?'}). Pick another probe, or remove that route.`);
    if (live.dnsServers.includes(p)) warnings.push(`${p} is one of the router's DNS servers. Probe traffic always goes through the main uplink, so while on the backup the router can't reach it: list another DNS server too, or pick another probe.`);
  }

  // Default routes that would compete with the failover routes.
  for (const r of live.routes) {
    if (!isDefault(r) || !inMain(r) || isMtm(r) || yes(r.disabled)) continue;
    const iface = routeInterface(r, live.addresses);
    const gw = bareGateway(String(r.gateway ?? ''));
    const dist = Number(r.distance) || 1;
    const viaMain = iface === input.mainInterface || (!!input.mainGateway && gw === input.mainGateway) || gw === input.mainInterface;
    const viaBackup = iface === input.backupInterface || (!!input.backupGateway && gw === input.backupGateway) || gw === input.backupInterface;
    if (yes(r.dynamic)) {
      if (viaMain && dist <= input.backupDistance && !mainDhcp && !mainPppoe) {
        problems.push(`A dynamic default route via ${r.gateway} (distance ${dist}) keeps traffic on ${input.mainInterface} whenever the link is up. Set the distance of whatever adds it above ${input.backupDistance}, then set up failover.`);
      } else if (viaBackup && dist <= mainCount) {
        problems.push(`${input.backupInterface} adds its own default route with distance ${dist} (from DHCP, PPPoE or the LTE APN), which competes with the main uplink. Set its default route distance above ${mainCount}, then set up failover.`);
      } else if (!viaMain && !viaBackup && dist <= input.backupDistance) {
        warnings.push(`A dynamic default route via ${r.gateway} (distance ${dist}) would be used before the backup when the main uplink fails.`);
      }
      continue;
    }
    if (viaMain || viaBackup) {
      if (r['.id']) disables.push({ id: r['.id'], gateway: String(r.gateway ?? ''), distance: String(r.distance ?? '') });
    } else if (dist <= input.backupDistance) {
      problems.push(`The default route via ${r.gateway} (distance ${dist}) goes through neither uplink and would compete with them. Remove it, or raise its distance above ${input.backupDistance}, first.`);
    }
  }

  if (problems.length) return { steps, warnings, problems, disables: [] };

  // The WAN interface list: the default firewall treats its members as the outside.
  const list = live.lists.find((l) => l.name === WAN_LIST);
  if (!list) steps.push({ command: '/interface/list/add', params: { name: WAN_LIST, comment: WF_COMMENT.list }, description: `Add the interface list ${WAN_LIST}` });
  const lanList = live.members.find((m) => m.list === 'LAN' && m.interface === input.backupInterface && !yes(m.disabled));
  if (lanList) warnings.push(`${input.backupInterface} is in the LAN interface list, so the default firewall trusts it. Take it out of LAN.`);
  for (const iface of [input.mainInterface, input.backupInterface]) {
    if (!live.members.some((m) => m.list === WAN_LIST && m.interface === iface)) {
      steps.push({ command: '/interface/list/member/add', params: { list: WAN_LIST, interface: iface, comment: WF_COMMENT.list }, description: `Add ${iface} to the ${WAN_LIST} interface list` });
    }
  }

  // Masquerade on the backup, unless a rule already covers it (by interface or by a list it's in or joins).
  const backupLists = new Set([
    ...live.members.filter((m) => m.interface === input.backupInterface && !yes(m.disabled)).map((m) => m.list),
    WAN_LIST,
  ]);
  const ownNat = live.nat.filter((r) => tagged(r, WF_COMMENT.nat));
  const covered = live.nat.some((r) => !tagged(r, WF_COMMENT.nat) && r.chain === 'srcnat' && !yes(r.disabled)
    && (r.action === 'masquerade' || r.action === 'src-nat')
    && !r['src-address'] && !r['dst-address'] && !r['src-address-list'] && !r['out-interface-list']?.startsWith('!')
    && (r['out-interface'] === input.backupInterface || (!!r['out-interface-list'] && backupLists.has(r['out-interface-list']))));
  if (!covered) {
    const nat = ownNat[0];
    if (!nat) {
      steps.push({ command: '/ip/firewall/nat/add', params: { chain: 'srcnat', 'out-interface': input.backupInterface, action: 'masquerade', comment: WF_COMMENT.nat },
        description: `Masquerade traffic leaving ${input.backupInterface}` });
    } else if (nat['out-interface'] !== input.backupInterface || yes(nat.disabled)) {
      steps.push({ command: '/ip/firewall/nat/set', params: { '.id': nat['.id'], 'out-interface': input.backupInterface, disabled: 'no' },
        description: `Masquerade traffic leaving ${input.backupInterface} (was ${nat['out-interface']})` });
    }
  }

  // Routes: the backup first, so a default route is there throughout.
  const mtmRoutes = live.routes.filter((r) => inMain(r));
  const ownBackup = mtmRoutes.filter((r) => tagged(r, WF_COMMENT.backup));
  const backupGw = gatewayOf(input.backupInterface, input.backupGateway);
  const backupWant: Row = { gateway: backupGw, distance: String(input.backupDistance) };
  if (!ownBackup[0]) {
    steps.push({ command: '/ip/route/add', params: { 'dst-address': '0.0.0.0/0', ...backupWant, comment: WF_COMMENT.backup },
      description: `Add the backup default route via ${backupGw}, distance ${input.backupDistance}` });
  } else if (bareGateway(ownBackup[0].gateway ?? '') !== backupGw || ownBackup[0].distance !== backupWant.distance || yes(ownBackup[0].disabled)) {
    steps.push({ command: '/ip/route/set', params: { '.id': ownBackup[0]['.id'], ...backupWant, disabled: 'no' },
      description: `Change the backup default route to via ${backupGw}, distance ${input.backupDistance}` });
  }

  const mainGw = gatewayOf(input.mainInterface, input.mainGateway);
  const ownProbes = mtmRoutes.filter((r) => tagged(r, WF_COMMENT.probe));
  input.probes.forEach((p) => {
    const have = ownProbes.find((r) => r['dst-address'] === `${p}/32`);
    if (!have) {
      steps.push({ command: '/ip/route/add', params: { 'dst-address': `${p}/32`, gateway: mainGw, scope: '10', comment: WF_COMMENT.probe },
        description: `Send probe traffic to ${p} only through the main uplink (via ${mainGw})` });
    } else if (bareGateway(have.gateway ?? '') !== mainGw || (have.scope ?? '10') !== '10' || yes(have.disabled)) {
      steps.push({ command: '/ip/route/set', params: { '.id': have['.id'], gateway: mainGw, scope: '10', disabled: 'no' },
        description: `Send probe traffic to ${p} through ${mainGw}` });
    }
  });

  const ownMain = mtmRoutes.filter((r) => tagged(r, WF_COMMENT.main));
  input.probes.forEach((p, i) => {
    const distance = String(i + 1);
    const have = ownMain.find((r) => bareGateway(r.gateway ?? '') === p);
    const want: Row = { gateway: p, 'check-gateway': 'ping', 'target-scope': '11', distance };
    if (!have) {
      steps.push({ command: '/ip/route/add', params: { 'dst-address': '0.0.0.0/0', ...want, comment: WF_COMMENT.main },
        description: `Add the main default route, checked by pinging ${p}, distance ${distance}` });
    } else if (have.distance !== distance || have['check-gateway'] !== 'ping' || have['target-scope'] !== '11' || yes(have.disabled)) {
      steps.push({ command: '/ip/route/set', params: { '.id': have['.id'], ...want, disabled: 'no' },
        description: `Change the main default route via ${p} to distance ${distance}, checked by ping` });
    }
  });

  // Now the failover routes are in, switch off the plain default routes they replace.
  for (const d of disables) {
    steps.push({ command: '/ip/route/set', params: { '.id': d.id, disabled: 'yes' },
      description: `Switch off the default route via ${d.gateway} (distance ${d.distance || 1}); Remove switches it back on` });
  }

  // What an earlier setup made that this one no longer needs.
  for (const r of ownMain) {
    if (!input.probes.includes(bareGateway(r.gateway ?? ''))) steps.push({ command: '/ip/route/remove', params: { '.id': r['.id'] }, description: `Remove the main default route via ${r.gateway}` });
  }
  for (const r of ownProbes) {
    if (!input.probes.some((p) => r['dst-address'] === `${p}/32`)) steps.push({ command: '/ip/route/remove', params: { '.id': r['.id'] }, description: `Remove the probe route to ${r['dst-address']}` });
  }
  for (const r of ownBackup.slice(1)) steps.push({ command: '/ip/route/remove', params: { '.id': r['.id'] }, description: `Remove a second backup route via ${r.gateway}` });
  if (covered) for (const r of ownNat) steps.push({ command: '/ip/firewall/nat/remove', params: { '.id': r['.id'] }, description: `Remove MikroMan's masquerade on ${r['out-interface']}: another rule covers ${input.backupInterface}` });
  else for (const r of ownNat.slice(1)) steps.push({ command: '/ip/firewall/nat/remove', params: { '.id': r['.id'] }, description: `Remove a second masquerade rule on ${r['out-interface']}` });
  for (const m of live.members) {
    if (tagged(m, WF_COMMENT.list) && m.list === WAN_LIST && m.interface !== input.mainInterface && m.interface !== input.backupInterface) {
      steps.push({ command: '/interface/list/member/remove', params: { '.id': m['.id'] }, description: `Take ${m.interface} out of the ${WAN_LIST} interface list` });
    }
  }

  const mainNat = live.nat.some((r) => r.chain === 'srcnat' && !yes(r.disabled) && (r.action === 'masquerade' || r.action === 'src-nat')
    && (r['out-interface'] === input.mainInterface || r['out-interface-list'] === WAN_LIST || !!live.members.find((m) => m.interface === input.mainInterface && m.list === r['out-interface-list'])));
  if (!mainNat) warnings.push(`Nothing masquerades traffic leaving ${input.mainInterface}. That's fine when the ISP routes your addresses; otherwise add a masquerade rule for it.`);

  return { steps, warnings, problems, disables };
}

/**
 * Plan the removal: put back the default routes setup switched off (or, when
 * there were none and nothing else is left, a plain default route via the main
 * gateway, so the router keeps its internet), then remove everything tagged.
 */
export function planWanFailoverRemoval(live: WfLive, cfg: WfInput | null, disabled: WfDisabledRoute[]): WfPlan {
  const steps: WfStep[] = [];
  const warnings: string[] = [];
  let restored = 0;
  for (const d of disabled) {
    // Not one of ours: after a restore the router can have given its id to another route.
    const r = live.routes.find((x) => x['.id'] === d.id && isDefault(x) && !isMtm(x))
      ?? live.routes.find((x) => isDefault(x) && inMain(x) && !isMtm(x) && yes(x.disabled) && x.gateway === d.gateway && (x.distance ?? '') === d.distance);
    if (!r) { warnings.push(`The default route via ${d.gateway} that setup switched off is gone, so it can't be switched back on.`); continue; }
    if (yes(r.disabled)) {
      steps.push({ command: '/ip/route/set', params: { '.id': r['.id'], disabled: 'no' }, description: `Switch the default route via ${r.gateway} back on` });
    }
    restored++;
  }
  const others = live.routes.filter((r) => isDefault(r) && inMain(r) && !isMtm(r) && !yes(r.disabled));
  if (!restored && !others.length && cfg) {
    const gw = gatewayOf(cfg.mainInterface, cfg.mainGateway);
    steps.push({ command: '/ip/route/add', params: { 'dst-address': '0.0.0.0/0', gateway: gw },
      description: `Add a plain default route via ${gw}, so the router keeps its internet` });
  }
  const own = (c: string) => live.routes.filter((r) => tagged(r, c));
  for (const r of own(WF_COMMENT.main)) steps.push({ command: '/ip/route/remove', params: { '.id': r['.id'] }, description: `Remove the main default route via ${r.gateway}` });
  for (const r of own(WF_COMMENT.backup)) steps.push({ command: '/ip/route/remove', params: { '.id': r['.id'] }, description: `Remove the backup default route via ${r.gateway}` });
  for (const r of own(WF_COMMENT.probe)) steps.push({ command: '/ip/route/remove', params: { '.id': r['.id'] }, description: `Remove the probe route to ${r['dst-address']}` });
  for (const r of live.nat.filter((x) => tagged(x, WF_COMMENT.nat))) steps.push({ command: '/ip/firewall/nat/remove', params: { '.id': r['.id'] }, description: `Remove the masquerade on ${r['out-interface']}` });
  const ownMembers = live.members.filter((m) => tagged(m, WF_COMMENT.list));
  for (const m of ownMembers) steps.push({ command: '/interface/list/member/remove', params: { '.id': m['.id'] }, description: `Take ${m.interface} out of the ${m.list} interface list` });
  for (const l of live.lists.filter((x) => tagged(x, WF_COMMENT.list))) {
    const left = live.members.filter((m) => m.list === l.name && !tagged(m, WF_COMMENT.list) && !yes(m.dynamic));
    if (!left.length) steps.push({ command: '/interface/list/remove', params: { '.id': l['.id'] }, description: `Remove the interface list ${l.name}, which setup added` });
  }
  return { steps, warnings, problems: [], disables: [] };
}

/** True when the router carries anything MTM's failover setup wrote. */
export function hasFailoverItems(live: Pick<WfLive, 'routes' | 'nat' | 'members'>): boolean {
  return live.routes.some(isMtm) || live.nat.some(isMtm) || live.members.some(isMtm);
}
