/**
 * ZeroTier setup (#465, from Ron), in the spirit of the CAPsMAN quick set:
 * routers join one ZeroTier network, hosted by one of them (RouterOS's own
 * controller) or by ZeroTier Central. Pure, so it is tested without a device.
 *
 *   hosted   One router is the controller: it creates the network, admits
 *            each router (authorized, with a fixed address) and gives the
 *            members routes, including, if asked, each router's own LANs
 *            through that router, so the sites reach each other.
 *   central  The routers join a network ZeroTier Central (or any other
 *            controller) hosts; it is authorized there, by its ZeroTier address.
 *
 * Each router needs the zerotier package (ARM and ARM64 only, and enough
 * flash: never on a 16 MB device with 200 KB free, Ron's hAP ac2), and
 * ZeroTier allowed in its device mode, which only someone at the router can
 * change. Installing the package reboots the router, so it's a step of its own.
 *
 * Everything it makes is named after the network: the interface `zt-<name>`,
 * the controller network `<name>`, members named after their devices, and a
 * firewall rule commented `mtm zerotier <name>`.
 */
import { cidrText, contains, intToIp, ipToInt, parseCidr, type Cidr } from './ipv4Renumber';
import { packageSpaceProblem } from './netinstall';

type Row = Record<string, string>;
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

export type ZtMode = 'hosted' | 'central';
export const ZT_INSTANCE = 'zt1';
export const ztInterface = (name: string) => `zt-${name}`;
export const ztComment = (name: string) => `mtm zerotier ${name}`;

export interface ZtMember {
  deviceId: number;
  /** The device's name, for the controller's member list. */
  name: string;
  /** Hosted: its fixed address in the network. */
  ip: string;
  /** Hosted: its own networks the other members reach through it. */
  lans: string[];
  /** Its ZeroTier address, once known (stored, to remove it from the controller later). */
  zt?: string | null;
}

export interface ZtNetworkInput {
  name: string;
  mode: ZtMode;
  /** Central: the network to join. Hosted: set once the controller has made it. */
  networkId: string | null;
  /** Hosted: the router that hosts the network; it is a member too. */
  controllerId: number | null;
  /** Hosted: the network's subnet; members get fixed addresses in it. */
  subnet: string;
  /** Accept everything from the network to the routers themselves. */
  openFirewall: boolean;
  members: ZtMember[];
}

/** What a device has, for ZeroTier. Menus the device lacks are null. */
export interface ZtLive {
  architecture: string | null;
  deviceMode: Row | null;
  packages: Row[];
  resource: Row;
  instances: Row[] | null;
  interfaces: Row[] | null;
  controllers: Row[] | null;
  members: Row[] | null;
  filter: Row[];
}

export interface ZtStep { command: string; params: Row; description: string }

export interface ZtReadiness {
  /** ready: the package runs. install: MTM can install it. blocked: someone must act at the router, or it can't run ZeroTier. */
  state: 'ready' | 'install' | 'blocked';
  problems: string[];
  /** The package's id and size, to install it. */
  package: { id: string; size: number } | null;
  pending: string[];
}

const NAME = /^[a-z0-9][a-z0-9-]{0,11}$/;
const NETWORK_ID = /^[0-9a-f]{16}$/;

export function ztReadiness(live: ZtLive): ZtReadiness {
  const problems: string[] = [];
  const pkg = live.packages.find((p) => p.name === 'zerotier');
  const installed = !!pkg && !yes(pkg.available) && !yes(pkg.disabled);
  const arch = (live.resource['architecture-name'] ?? live.architecture ?? '').toLowerCase();
  const pending = live.packages.filter((p) => p.name !== 'zerotier' && (p.scheduled ?? '') !== '').map((p) => `${p.name} (${p.scheduled})`);
  if (arch && arch !== 'arm' && arch !== 'arm64') {
    problems.push(`ZeroTier runs only on ARM and ARM64 routers; this one is ${arch}.`);
  }
  // Device mode: only someone at the router can turn ZeroTier on (moot on another architecture).
  if (!problems.length && live.deviceMode && live.deviceMode.zerotier !== undefined && !yes(live.deviceMode.zerotier)) {
    problems.push('Device mode has ZeroTier turned off. Turn it on at the router: run /system/device-mode/update zerotier=yes, then press the reset button or power-cycle it within 5 minutes.');
  }
  if (installed || problems.length) return { state: installed && !problems.length ? 'ready' : 'blocked', problems, package: null, pending };
  if (!pkg) {
    problems.push('The router doesn\'t offer the zerotier package. It needs RouterOS 7 with internet access to download it, or install the package from a file.');
    return { state: 'blocked', problems, package: null, pending };
  }
  const size = Number(pkg.size) || 0;
  const space = packageSpaceProblem(size, Number(live.resource['free-hdd-space']) || null, Number(live.resource['total-hdd-space']) || null);
  if (space) problems.push(space);
  if (pending.length) problems.push(`Other package changes are waiting on this router (${pending.join(', ')}). Installing ZeroTier would make them too, so apply or cancel them first.`);
  return { state: problems.length ? 'blocked' : 'install', problems, package: { id: pkg['.id'], size }, pending };
}

/** The instance's ZeroTier address: the first ten characters of its public identity. */
export function ztAddress(instance: Row | undefined): string | null {
  const id = instance?.['identity.public'] ?? '';
  return /^[0-9a-f]{10}:/.test(id) ? id.slice(0, 10) : null;
}

const instanceOf = (live: ZtLive) => live.instances?.find((i) => i.name === ZT_INSTANCE) ?? live.instances?.[0];

/** Fixed addresses: the controller first, then each member, from .1. */
export function assignAddresses(subnet: string, deviceIds: number[], taken: Record<number, string> = {}): Record<number, string> | null {
  const c = parseCidr(subnet);
  if (!c) return null;
  const out: Record<number, string> = {};
  const used = new Set(Object.values(taken));
  const size = 2 ** (32 - c.prefix);
  let next = 1;
  for (const id of deviceIds) {
    if (taken[id]) { out[id] = taken[id]; continue; }
    while (next < size - 1 && used.has(intToIp(c.base + next))) next++;
    if (next >= size - 1) return null;
    out[id] = intToIp(c.base + next);
    used.add(out[id]);
    next++;
  }
  return out;
}

/** The pool for members added later: the top half of the subnet. */
export function ipRange(subnet: string): string {
  const c = parseCidr(subnet)!;
  const size = 2 ** (32 - c.prefix);
  const first = c.base + Math.max(Math.floor(size / 2), 1);
  const last = c.base + size - 2;
  return `${intToIp(first)}-${intToIp(last)}`;
}

/** The routes the controller gives its members: the subnet, then each member's LANs through it. */
export function ztRoutes(input: Pick<ZtNetworkInput, 'subnet' | 'members'>): string {
  return [cidrText(parseCidr(input.subnet)!), ...input.members.flatMap((m) => m.lans.map((l) => `${l}@${m.ip}`))].join(',');
}

const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map((s) => parseCidr(s)!);
const overlaps = (x: Cidr, y: Cidr) => contains(x.prefix <= y.prefix ? x : y, (x.prefix <= y.prefix ? y : x).base);

/** Checks a request as the UI does; member addresses are assigned here. */
export function parseZtNetwork(body: unknown, existing?: { name: string; mode: ZtMode; network_id: string | null; members: ZtMember[] } | null): { input: ZtNetworkInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = existing?.name ?? (typeof b.name === 'string' ? b.name.trim().toLowerCase() : '');
  if (!NAME.test(name)) return { error: 'Name the network with up to 12 lowercase letters, digits and dashes, e.g. "sites".' };
  const mode: ZtMode = existing?.mode ?? (b.mode === 'central' ? 'central' : 'hosted');
  const ids = Array.isArray(b.members) ? b.members : [];
  const memberIds: number[] = [];
  for (const m of ids) {
    const id = Number((m as { deviceId?: unknown })?.deviceId);
    if (!Number.isInteger(id) || id <= 0) return { error: 'Choose the routers that join.' };
    if (!memberIds.includes(id)) memberIds.push(id);
  }
  if (memberIds.length > 64) return { error: 'At most 64 routers in one network here.' };
  const openFirewall = b.openFirewall !== false;

  if (mode === 'central') {
    // An existing network keeps its ID: another one is another network, for every router in it.
    const networkId = existing?.network_id ?? (typeof b.networkId === 'string' ? b.networkId.trim().toLowerCase() : '');
    if (!NETWORK_ID.test(networkId)) return { error: 'Enter the 16-character network ID from ZeroTier Central.' };
    if (!memberIds.length) return { error: 'Choose at least one router to join.' };
    return { input: { name, mode, networkId, controllerId: null, subnet: '', openFirewall, members: memberIds.map((deviceId) => ({ deviceId, name: '', ip: '', lans: [] })) } };
  }

  const controllerId = Number(b.controllerId);
  if (!Number.isInteger(controllerId) || controllerId <= 0) return { error: 'Choose the router that hosts the network.' };
  const subnetC = typeof b.subnet === 'string' ? parseCidr(b.subnet) : null;
  if (!subnetC || subnetC.prefix < 16 || subnetC.prefix > 28 || !PRIVATE.some((p) => overlaps(p, subnetC) && p.prefix <= subnetC.prefix)) {
    return { error: 'Enter a private subnet for the network, /16 to /28, e.g. 172.27.27.0/24.' };
  }
  const subnet = cidrText(subnetC);
  // The controller is a member too, first.
  const all = [controllerId, ...memberIds.filter((id) => id !== controllerId)];
  if (all.length < 2) return { error: 'Choose at least one router to join besides the one that hosts it.' };
  const lansIn = new Map<number, unknown>();
  for (const m of ids) lansIn.set(Number((m as { deviceId?: unknown }).deviceId), (m as { lans?: unknown }).lans);
  // Keep the addresses members already have.
  const taken = Object.fromEntries((existing?.members ?? []).filter((m) => all.includes(m.deviceId) && contains(subnetC, ipToInt(m.ip) ?? -1)).map((m) => [m.deviceId, m.ip]));
  const addrs = assignAddresses(subnet, all, taken);
  if (!addrs) return { error: `${subnet} is too small for ${all.length} routers.` };
  const members: ZtMember[] = [];
  const seenLans: { lan: Cidr; id: number }[] = [];
  for (const id of all) {
    const raw = lansIn.get(id);
    const list = Array.isArray(raw) ? raw : [];
    if (list.length > 16) return { error: 'At most 16 networks per router.' };
    const lans: string[] = [];
    for (const l of list) {
      const c = typeof l === 'string' && /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(l.trim()) ? parseCidr(l) : null;
      if (!c || c.prefix < 8) return { error: `${String(l)} isn't a network: write it as 10.1.0.0/24.` };
      if (overlaps(c, subnetC)) return { error: `${cidrText(c)} overlaps the ZeroTier subnet ${subnet}.` };
      const clash = seenLans.find((s) => overlaps(s.lan, c));
      if (clash) return { error: `${cidrText(c)} is shared by two routers: each network can be reached through one router only.` };
      seenLans.push({ lan: c, id });
      if (!lans.includes(cidrText(c))) lans.push(cidrText(c));
    }
    members.push({ deviceId: id, name: '', ip: addrs[id], lans });
  }
  return { input: { name, mode, networkId: existing?.network_id ?? null, controllerId, subnet, openFirewall, members } };
}

/** The input chain's first drop: the accept rule goes before it. */
function firstDrop(filter: Row[]): Row | undefined {
  return filter.find((r) => r.chain === 'input' && !yes(r.disabled) && !yes(r.dynamic) && (r.action === 'drop' || r.action === 'reject'));
}

/**
 * One router's part: the instance on, the interface on the network, and the
 * firewall rule. `input` null removes it. Without a network ID yet (the
 * controller's own network, still to be made) the interface waits.
 */
export function planZtMember(name: string, input: ZtNetworkInput | null, live: ZtLive): { steps: ZtStep[]; warnings: string[] } {
  const steps: ZtStep[] = [];
  const warnings: string[] = [];
  const iface = ztInterface(name);
  const comment = ztComment(name);
  const mine = live.interfaces?.find((i) => i.name === iface && !yes(i.dynamic));
  const rule = live.filter.find((r) => r.comment === comment && !yes(r.dynamic));
  if (!input) {
    if (rule) steps.push({ command: '/ip/firewall/filter/remove', params: { '.id': rule['.id'] }, description: `Remove the firewall rule for ${iface}` });
    if (mine) steps.push({ command: '/zerotier/interface/remove', params: { '.id': mine['.id'] }, description: `Leave the network: remove ${iface}` });
    return { steps, warnings };
  }
  const inst = instanceOf(live);
  if (inst && yes(inst.disabled)) {
    steps.push({ command: '/zerotier/set', params: { '.id': inst['.id'], disabled: 'no' }, description: `Turn on the ZeroTier instance ${inst.name}` });
  }
  if (input.networkId) {
    const sameNetwork = live.interfaces?.find((i) => i.network === input.networkId && i.name !== iface);
    if (sameNetwork) warnings.push(`It is already on this network as ${sameNetwork.name}; that interface is left as it is.`);
    if (!mine) {
      steps.push({ command: '/zerotier/interface/add', params: { instance: inst?.name ?? ZT_INSTANCE, name: iface, network: input.networkId, comment }, description: `Join the network ${input.networkId} as ${iface}` });
    } else if (mine.network !== input.networkId || yes(mine.disabled)) {
      steps.push({ command: '/zerotier/interface/set', params: { '.id': mine['.id'], network: input.networkId, disabled: 'no' }, description: `Point ${iface} at the network ${input.networkId}` });
    }
  }
  const drop = firstDrop(live.filter);
  if (input.openFirewall && drop && !rule) {
    steps.push({ command: '/ip/firewall/filter/add', params: { chain: 'input', action: 'accept', 'in-interface': iface, comment, 'place-before': drop['.id'] },
      description: `Let the network's members reach the router (before "${drop.comment || 'drop'}")` });
  } else if (!input.openFirewall && rule) {
    steps.push({ command: '/ip/firewall/filter/remove', params: { '.id': rule['.id'] }, description: `Remove the firewall rule for ${iface}` });
  }
  return { steps, warnings };
}

/**
 * Why this router can't be set up: it has something of the network's name that
 * MikroMan didn't make. It would be changed now, and deleted by Remove later,
 * with everything on it. `known`: MikroMan has this router down as set up.
 */
export function ztNameTaken(name: string, live: ZtLive, role: { controller: boolean; known: boolean }): string | null {
  if (role.known) return null;
  const iface = ztInterface(name);
  const mine = live.interfaces?.find((i) => i.name === iface && !yes(i.dynamic));
  if (mine && mine.comment !== ztComment(name)) return `It already has a ZeroTier interface ${iface} that MikroMan didn't make. Choose another name for the network, or rename that interface first.`;
  if (role.controller && live.controllers?.some((c) => c.name === name)) return `It already hosts a ZeroTier network named ${name} that MikroMan didn't make. Choose another name.`;
  return null;
}

/**
 * The controller's part, hosted only: the network, with its routes and pool,
 * and each member admitted with its address. `ztAddresses` holds the members'
 * ZeroTier addresses known so far; one not known yet is admitted when it joins.
 * `removed`: the addresses of routers taken out of the network.
 */
export function planZtController(name: string, input: ZtNetworkInput | null, live: ZtLive, ztAddresses: Record<number, string | null>, removed: string[] = []): { steps: ZtStep[]; warnings: string[] } {
  const steps: ZtStep[] = [];
  const warnings: string[] = [];
  const net = live.controllers?.find((c) => c.name === name);
  const ours = (live.members ?? []).filter((m) => m.network === name);
  if (!input) {
    for (const m of ours) steps.push({ command: '/zerotier/controller/member/remove', params: { '.id': m['.id'] }, description: `Remove the member ${m.name || m['zt-address']}` });
    if (net) steps.push({ command: '/zerotier/controller/remove', params: { '.id': net['.id'] }, description: `Remove the network ${name}` });
    return { steps, warnings };
  }
  const want: Row = { name, private: 'yes', 'ip-range': ipRange(input.subnet), routes: ztRoutes(input) };
  if (!net) {
    steps.push({ command: '/zerotier/controller/add', params: { instance: ZT_INSTANCE, ...want }, description: `Create the network ${name} (${input.subnet}, private)` });
  } else {
    const changed: Row = {};
    for (const [k, v] of Object.entries(want)) if (norm(k, net[k]) !== norm(k, v)) changed[k] = v;
    if (Object.keys(changed).length) steps.push({ command: '/zerotier/controller/set', params: { '.id': net['.id'], ...changed }, description: `Update the network ${name} (${Object.keys(changed).join(', ')})` });
  }
  const wanted = new Set<string>();
  for (const m of input.members) {
    const addr = ztAddresses[m.deviceId];
    if (!addr) { warnings.push(`${m.name} has no ZeroTier address yet; it is admitted when it joins.`); continue; }
    wanted.add(addr);
    const cur = ours.find((x) => x['zt-address'] === addr);
    const params: Row = { name: m.name, authorized: 'yes', 'ip-address': m.ip };
    if (!cur) {
      steps.push({ command: '/zerotier/controller/member/add', params: { network: name, 'zt-address': addr, ...params }, description: `Admit ${m.name} (${addr}) as ${m.ip}` });
    } else if (cur.name !== m.name || !yes(cur.authorized) || (cur['ip-address'] ?? '') !== m.ip) {
      steps.push({ command: '/zerotier/controller/member/set', params: { '.id': cur['.id'], ...params }, description: `Admit ${m.name} (${addr}) as ${m.ip}` });
    }
  }
  // Routers taken out of the network: their entries go. Anyone else admitted
  // on the router (a laptop, a phone) is left alone.
  for (const addr of removed) {
    const cur = ours.find((x) => x['zt-address'] === addr);
    if (cur && !wanted.has(addr)) steps.push({ command: '/zerotier/controller/member/remove', params: { '.id': cur['.id'] }, description: `Remove the member ${cur.name || addr} (${addr})` });
  }
  return { steps, warnings };
}

/** RouterOS prints a list with commas and may drop a range's spaces; compare loosely. */
function norm(k: string, v: string | undefined): string {
  const s = (v ?? '').replace(/\s+/g, '');
  if (k === 'private') return yes(s) ? 'y' : 'n';
  return s;
}

/** The menus a plan may write, for the device writer. */
export const ZT_WRITE_COMMANDS = new Set([
  '/zerotier/set', '/zerotier/interface/add', '/zerotier/interface/set', '/zerotier/interface/remove',
  '/zerotier/controller/add', '/zerotier/controller/set', '/zerotier/controller/remove',
  '/zerotier/controller/member/add', '/zerotier/controller/member/set', '/zerotier/controller/member/remove',
  '/ip/firewall/filter/add', '/ip/firewall/filter/remove',
]);
