/**
 * Adopting a factory-default MikroTik device.
 *
 * A brand-new MikroTik is visible the moment it is plugged in — it announces
 * itself over MNDP/CDP and every managed neighbour reports it — but it cannot be
 * adopted, because its factory configuration puts it on `192.168.88.1/24` with
 * no DHCP client and no default route. It is on the wire but not on the network,
 * so the manager has no path to it and the only way in was Winbox by MAC.
 *
 * What makes automatic adoption possible is that the manager does not need a
 * path of its own: a *managed* device on the same broadcast domain already has
 * one. Established against a real CRS310-8G+2S+ on RouterOS 7.21.4:
 *
 *   - the API service is already enabled on a factory device, so nothing needs
 *     turning on — the only true blocker is reachability
 *   - a managed neighbour given a temporary address in 192.168.88.0/24 can reach
 *     the target immediately (ping 399µs)
 *   - `/tool/fetch` on that neighbour can drive the target's REST API, which
 *     gives full read *and* write access without an interactive session
 *
 * So adoption is: borrow a neighbour, give the target an address on the real
 * network, hand it back. This module is the decision-making half — which
 * neighbour to borrow, which addresses are safe to use, and what to do — kept
 * pure so it can be tested without touching hardware.
 *
 * Two findings that shaped the safety rules, both observed rather than assumed:
 *
 * **Credentials.** Modern MikroTik units ship with a unique password printed on
 * the device, not a blank one. Assuming blank produced a 401 that looked exactly
 * like a broken auth mechanism and cost real time chasing it. The password must
 * come from the operator; there is nothing to guess.
 *
 * **Address checks.** Probing for a free address, `192.168.0.64` answered ping
 * while being absent from the ARP table. Either check alone would have handed a
 * duplicate address to a switch, so both are required.
 */

export interface NeighborRow {
  neighbor_mac: string | null;
  neighbor_address: string | null;
  neighbor_identity: string | null;
  neighbor_platform: string | null;
  from_device_id: number;
  from_interface: string | null;
  discovered_at?: string | Date | null;
}

export interface AdoptionCandidate {
  mac: string;
  address: string;
  identity: string | null;
  /** Managed device ids that can see it — any of them can act as jump host. */
  seenBy: number[];
  /** The port each of them sees it on, by device id (#702). */
  ports: Record<number, string>;
  /** True when the address is the MikroTik factory default. */
  factoryDefault: boolean;
}

/** RouterOS ships every unconfigured device on this address. */
export const FACTORY_ADDRESS = '192.168.88.1';
/** Comment written on anything temporary, so orphans are findable. */
export const TEMP_COMMENT = 'mtm-adopt-temporary';
/** Comment written on configuration adoption adds, so it can be identified later. */
export const ADOPTED_COMMENT = 'mtm-adopted';

/**
 * Group raw neighbour rows into adoptable candidates.
 *
 * A device is a candidate when it is a MikroTik we do not manage and it reports
 * an address we could reach if we shared its subnet. The same device is normally
 * reported by several managed neighbours — on the reference fleet a single new
 * switch appeared four times — so rows are collapsed by MAC and every reporter
 * is kept, because each one is a potential jump host.
 */
export function collectCandidates(rows: NeighborRow[]): AdoptionCandidate[] {
  const byMac = new Map<string, AdoptionCandidate>();

  for (const r of rows) {
    const mac = (r.neighbor_mac || '').toUpperCase().trim();
    const address = (r.neighbor_address || '').trim();
    if (!mac || !address) continue;
    // Only MikroTik. LLDP happily reports switches from other vendors, and none
    // of this applies to them.
    if (!/mikrotik/i.test(r.neighbor_platform || '')) continue;
    if (!isIpv4(address)) continue;

    const existing = byMac.get(mac);
    if (existing) {
      if (!existing.seenBy.includes(r.from_device_id)) existing.seenBy.push(r.from_device_id);
      if (r.from_interface) existing.ports[r.from_device_id] ??= r.from_interface;
      continue;
    }
    byMac.set(mac, {
      mac,
      address,
      identity: r.neighbor_identity || null,
      seenBy: [r.from_device_id],
      ports: r.from_interface ? { [r.from_device_id]: r.from_interface } : {},
      factoryDefault: address === FACTORY_ADDRESS,
    });
  }

  return [...byMac.values()];
}

/**
 * Whether the manager could already reach this address directly.
 *
 * If it could, adoption does not need a jump host at all and the normal "add
 * device" path applies. Reachability is decided by whether the target shares a
 * subnet with a device we already manage, which is the best proxy available
 * without attempting a connection.
 */
export function needsJumpHost(targetAddress: string, managedAddresses: string[], prefix = 24): boolean {
  return !managedAddresses.some((m) => sameSubnet(targetAddress, m, prefix));
}

/**
 * Choose a temporary address for the jump host inside the target's subnet.
 *
 * Must avoid the target itself and anything the jump host already holds. Counts
 * down from .250 because the low end of a factory subnet is where a DHCP pool
 * would sit if one were ever enabled.
 */
export function pickTempAddress(
  targetAddress: string,
  taken: string[],
  prefix = 24
): string | null {
  return tempAddressCandidates(targetAddress, taken, prefix)[0] ?? null;
}

/**
 * Every temporary address worth trying, best first. The jump host doesn't
 * know who else is on the target's segment, so each is checked for occupancy
 * on the wire before it's used (outside review C9).
 */
export function tempAddressCandidates(targetAddress: string, taken: string[], prefix = 24): string[] {
  if (!isIpv4(targetAddress)) return [];
  const used = new Set([targetAddress, ...taken.map(stripPrefix)]);
  const base = targetAddress.split('.').slice(0, 3).join('.');
  const out: string[] = [];
  for (let host = 250; host >= 200; host--) {
    const candidate = `${base}.${host}`;
    if (!used.has(candidate)) out.push(`${candidate}/${prefix}`);
  }
  return out;
}

/**
 * The interface on the jump host that faces the target: the bridge when the
 * port it was seen on is a bridge member, the port itself otherwise. Null
 * when that can't be told, so the caller refuses rather than guess "bridge".
 */
export function jumpInterface(
  seenOn: string[],
  bridgePorts: { interface?: string; bridge?: string }[],
  interfaces: { name?: string }[],
): string | null {
  const names = new Set(interfaces.map((i) => i.name).filter(Boolean));
  const found = new Set<string>();
  for (const raw of seenOn) {
    // LLDP can report "bridge/ether2": the bridge, then the port.
    const [first, port] = raw.includes('/') ? [raw.slice(0, raw.indexOf('/')), raw.slice(raw.lastIndexOf('/') + 1)] : [null, raw];
    const member = bridgePorts.find((p) => p.interface === port)?.bridge;
    const iface = member ?? (first && names.has(first) ? first : port);
    if (names.has(iface)) found.add(iface);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** The device type to register an adopted device under, from what it reports. */
export function detectDeviceType(boardName: string | undefined, interfaces: { type?: string; name?: string }[]): 'router' | 'switch' | 'wireless_ap' | 'wisp' {
  // Dedicated outdoor radio families. General-purpose hAP/cAP/wAP equipment
  // stays an AP unless an operator explicitly chooses WISP Radio.
  const board = (boardName ?? '').trim();
  if (/^(?:RB)?(?:LHG|SXT|QRT|LDF|DynaDish|NetMetal|NetBox|BaseBox|mANTBox|Groove|Metal|Cube|Wireless Wire)/i.test(board)
    || interfaces.some(i => /w60g/i.test(i.type ?? '') || /^wlan60-/i.test(i.name ?? ''))) return 'wisp';
  const wireless = interfaces.some((i) => /^(wlan|wifi)/i.test(i.type || '') || /^(wlan|wifi)\d/i.test(i.name || ''));
  if (wireless) return 'wireless_ap';
  if (/^(CRS|CSS)/i.test((boardName || '').trim())) return 'switch';
  return 'router';
}

/** Does any of the device's interfaces carry this MAC? */
export function hasMac(interfaces: { 'mac-address'?: string }[], mac: string): boolean {
  const want = mac.toUpperCase().replace(/-/g, ':');
  return interfaces.some((i) => (i['mac-address'] || '').toUpperCase() === want);
}

export interface AddressVerdict {
  ok: boolean;
  reason?: string;
}

/**
 * Validate the permanent address an operator chose for the device.
 *
 * Deliberately refuses an address outside the jump host's own subnet. Getting
 * this wrong strands the device: it would take the address, stop answering on
 * the factory one, and be unreachable from both networks at once — recoverable
 * only by physically resetting it.
 */
export function validateTargetAddress(
  address: string,
  managerSubnetPeer: string,
  prefix = 24,
  knownInUse: string[] = []
): AddressVerdict {
  const bare = stripPrefix(address);
  if (!isIpv4(bare)) return { ok: false, reason: `${address} is not a valid IPv4 address` };

  const role = hostRole(bare, prefix);
  if (role === 'network') return { ok: false, reason: 'that is a network address, not a host address' };
  if (role === 'broadcast') return { ok: false, reason: 'that is the broadcast address' };

  if (!sameSubnet(bare, managerSubnetPeer, prefix)) {
    return {
      ok: false,
      reason: `${bare} is not in the same subnet as ${managerSubnetPeer}, so the manager would not be able to reach it`,
    };
  }
  if (knownInUse.map(stripPrefix).includes(bare)) {
    return { ok: false, reason: `${bare} is already in use` };
  }
  return { ok: true };
}

export interface RestOp {
  method: 'get' | 'put' | 'post' | 'patch' | 'delete';
  path: string;
  body?: Record<string, string>;
  /** Human wording for the progress log. */
  describe: string;
}

/**
 * The ordered REST calls that turn a factory device into a reachable one.
 *
 * Additive first. The factory address is left in place while the new one is
 * proven, so a failure halfway leaves the device exactly as reachable as it was
 * rather than stranded. Removing the factory address is a separate, later step
 * performed over the *new* path once that path is known to work.
 *
 * The default route matters as much as the address: the manager here sits on a
 * different subnet from the switches, so an address alone would let the device
 * receive traffic and be unable to reply.
 */
export function buildAdoptionOps(opts: {
  targetAddress: string;
  gateway: string;
  bridgeInterface?: string;
  identity?: string;
}): RestOp[] {
  const iface = opts.bridgeInterface || 'bridge';
  const ops: RestOp[] = [
    {
      method: 'put',
      path: 'ip/address',
      body: { address: opts.targetAddress, interface: iface, comment: ADOPTED_COMMENT },
      describe: `add ${opts.targetAddress} on ${iface}`,
    },
    {
      method: 'put',
      path: 'ip/route',
      body: { 'dst-address': '0.0.0.0/0', gateway: opts.gateway, comment: ADOPTED_COMMENT },
      describe: `add default route via ${opts.gateway}`,
    },
  ];
  if (opts.identity?.trim()) {
    ops.push({
      method: 'post',
      path: 'system/identity/set',
      body: { name: opts.identity.trim() },
      describe: `set identity to ${opts.identity.trim()}`,
    });
  }
  return ops;
}

/**
 * The shortest password adoption will set on a device that has none (#648).
 * RouterOS itself takes any length, an empty one included, which is the
 * problem being fixed.
 */
export const MIN_NEW_PASSWORD = 8;

/**
 * What's wrong with a new password for a device that has none, or null.
 * The dialog shows the same rules before anything is sent.
 */
export function newPasswordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string' || !pw) return 'A device with no password needs a new password, set as it is adopted';
  if (pw.length < MIN_NEW_PASSWORD) return `The new password needs at least ${MIN_NEW_PASSWORD} characters`;
  return null;
}

/**
 * Give the login user a password (#648). Older units, and any unit reset
 * without a printed password, come up as `admin` with none; adoption sets
 * one before it changes anything else, so the device is never on the network
 * with an address and no password.
 */
export function setPasswordOp(username: string, password: string): RestOp {
  return {
    method: 'post',
    path: 'user/set',
    body: { numbers: username, password },
    describe: `set a password for ${username}`,
  };
}

/** `Authorization` and `Content-Type`, in the single comma-joined string fetch expects. */
export function fetchAuthHeader(username: string, password: string): string {
  const basic = Buffer.from(`${username}:${password}`).toString('base64');
  return `Authorization: Basic ${basic},Content-Type: application/json`;
}

// ── address helpers ────────────────────────────────────────────────────────

export function isIpv4(s: string): boolean {
  const parts = stripPrefix(s).split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

export function stripPrefix(s: string): string {
  return (s || '').split('/')[0].trim();
}

export function sameSubnet(a: string, b: string, prefix = 24): boolean {
  const x = stripPrefix(a);
  const y = stripPrefix(b);
  if (!isIpv4(x) || !isIpv4(y)) return false;
  const mask = prefix >= 32 ? -1 : ~((1 << (32 - prefix)) - 1);
  return (ipToInt(x) & mask) === (ipToInt(y) & mask);
}

/** Whether an address is the network or broadcast address of its subnet. */
export function hostRole(ip: string, prefix: number): 'network' | 'broadcast' | 'host' {
  if (prefix >= 31) return 'host';
  const hostBits = 32 - prefix;
  const hostPart = ipToInt(ip) % 2 ** hostBits;
  if (hostPart === 0) return 'network';
  if (hostPart === 2 ** hostBits - 1) return 'broadcast';
  return 'host';
}

export function ipToInt(ip: string): number {
  return stripPrefix(ip).split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

// ── Telling a new device from an established one ───────────────────────────

/**
 * Two quite different situations produce a discovered MikroTik, and treating
 * them the same is how this feature could do real damage.
 *
 * **An established device.** The manager has just been pointed at a network
 * full of switches that are already configured and working. They need
 * credentials and nothing else; the old "add to manager" flow is exactly right.
 * Writing an address or an identity to one of these would be modifying
 * production configuration nobody asked us to touch.
 *
 * **A factory device.** Straight out of the box, on 192.168.88.1, unreachable.
 * This is the one that needs adopting.
 *
 * Reachability alone cannot tell them apart, which was the flaw in the first
 * version: an established switch on a subnet we do not route to is unreachable
 * *and* fully configured, and would have been offered for adoption. So the test
 * is what the device looks like, not whether we can get to it.
 */

export type AdoptionMode =
  /** Configure it first, then register. Factory-default devices only. */
  | 'adopt'
  /** Register with credentials, changing nothing. Everything else. */
  | 'add';

export interface ModeRecommendation {
  mode: AdoptionMode;
  /** How sure we are, which decides whether the UI argues or just defaults. */
  confidence: 'high' | 'low';
  reasons: string[];
}

/** RouterOS's out-of-the-box system identity. */
export const FACTORY_IDENTITY = 'MikroTik';

/** Product names a factory reset has been seen to leave as the identity, or could. */
const PRODUCT_NAMES = /^(?:[hcwm]AP|hEX|Chateau|Audience|LtAP|LHG|SXT|LDF|QRT|mANTBox|NetMetal|NetBox|BaseBox|OmniTIK|DISC|Groove|Metal|KNOT)$/;

/**
 * Whether an identity is one RouterOS gives a device itself. It isn't always
 * "MikroTik": a factory-reset hAP ac calls itself "hAP" (#702). So a bare
 * product name counts, and, once the board name can be read, so does that name
 * or its leading words. "hAP kitchen" is a name somebody gave it.
 */
export function isFactoryIdentity(identity: string | null | undefined, boardName?: string | null): boolean {
  const name = (identity || '').trim();
  if (!name) return false;
  if (name === FACTORY_IDENTITY || PRODUCT_NAMES.test(name)) return true;
  const board = (boardName || '').trim();
  return board === name || board.startsWith(`${name} `);
}

/**
 * Which flow to offer, decided from neighbour data alone.
 *
 * Only two signals are visible before connecting, and both are strong: the
 * factory address and the factory identity. A device showing both is new. A
 * device showing neither is somebody's working switch, however unreachable it
 * happens to be from here.
 */
export function recommendMode(candidate: {
  address: string;
  identity: string | null;
  reachableDirectly?: boolean;
}): ModeRecommendation {
  const onFactoryAddress = candidate.address === FACTORY_ADDRESS;
  const hasFactoryIdentity = isFactoryIdentity(candidate.identity);
  const reasons: string[] = [];

  if (onFactoryAddress) reasons.push(`still on the factory address ${FACTORY_ADDRESS}`);
  if (hasFactoryIdentity) reasons.push(`identity is still "${(candidate.identity || '').trim()}"`);

  if (onFactoryAddress && hasFactoryIdentity) {
    return { mode: 'adopt', confidence: 'high', reasons };
  }

  // One signal without the other. Could be a factory device someone has half
  // configured, or a real device that happens to be unnamed. Offer adoption but
  // say it is a guess, so the choice lands with the operator.
  if (onFactoryAddress || hasFactoryIdentity) {
    reasons.push('but not both of the usual factory markers — worth confirming');
    return { mode: 'adopt', confidence: 'low', reasons };
  }

  reasons.push('has its own address and identity, so it is already configured');
  if (candidate.reachableDirectly === false) {
    // The case that matters: configured, but we have no route. Not an adoption
    // problem, and adopting it would rewrite a working device.
    reasons.push('not reachable from here — it needs a route or a credential, not adoption');
  }
  return { mode: 'add', confidence: 'high', reasons };
}

export interface FactoryAssessment {
  isFactory: boolean;
  signals: string[];
  warnings: string[];
}

/**
 * Confirm a device really is unconfigured, after authenticating and before
 * writing anything.
 *
 * The pre-connection guess uses the two fields neighbour discovery exposes.
 * Once connected there is far more to go on, and this is the last point at
 * which we can decline harmlessly. It exists so that a wrong choice in the UI
 * cannot quietly reconfigure production equipment.
 *
 * Fixtures for the thresholds come from the reference CRS310 as delivered: a
 * single address carrying RouterOS's own `defconf` comment, one user, and the
 * default identity.
 */
export function assessFactoryState(state: {
  identity?: string | null;
  /** /system/resource's board-name, e.g. "hAP ac". */
  boardName?: string | null;
  addresses?: { address?: string; comment?: string }[];
  users?: { name?: string }[];
}): FactoryAssessment {
  const signals: string[] = [];
  const warnings: string[] = [];

  const identity = (state.identity || '').trim();
  if (isFactoryIdentity(identity, state.boardName)) signals.push('default identity');
  else if (identity) warnings.push(`identity is "${identity}", not the factory default`);

  const addresses = state.addresses ?? [];
  const defconf = addresses.filter((a) => (a.comment || '').includes('defconf'));
  if (defconf.length > 0) signals.push('address carries RouterOS defconf comment');

  const nonFactory = addresses.filter(
    (a) => stripPrefix(a.address || '') !== FACTORY_ADDRESS
  );
  if (nonFactory.length > 0) {
    warnings.push(
      `has ${nonFactory.length} address(es) beyond the factory one: ` +
      nonFactory.map((a) => a.address).join(', ')
    );
  }

  const users = state.users ?? [];
  if (users.length === 1) signals.push('single default user');
  else if (users.length > 1) warnings.push(`${users.length} user accounts are configured`);

  // Any warning is disqualifying. This is deliberately strict: refusing to adopt
  // a genuinely new device costs one override, while adopting a live one
  // rewrites its addressing.
  return { isFactory: warnings.length === 0 && signals.length > 0, signals, warnings };
}

// ── Deciding the device's permanent addressing ─────────────────────────────

/**
 * How the new device should get its management address.
 *
 * The first version of this asked for one thing — an IPv4 address — and
 * inferred everything else: a /24 prefix, a gateway at `.1`, and the address
 * landing on the untagged `bridge`. Every one of those is a guess about
 * somebody else's network, and two of them are guesses that strand a device if
 * wrong.
 *
 * A management interface very often does not belong on the native VLAN, the
 * gateway is frequently not `.1`, and plenty of operators would rather hand the
 * device a reservation from DHCP than hand-pick an address at all. So the shape
 * of the addressing is now asked for rather than assumed.
 */
export type AddressPlan =
  | {
      mode: 'dhcp';
      /** Management VLAN. Omitted means the untagged bridge. */
      vlanId?: number;
      /** Name of the VLAN interface; `bridge-vlanN` when left out (#702). */
      vlanName?: string;
    }
  | {
      mode: 'static';
      address: string;
      /** Real prefix length. Not everything is a /24. */
      prefix: number;
      /** Required: there is no safe way to infer this. */
      gateway: string;
      vlanId?: number;
      vlanName?: string;
    };

/** Interface the address lands on: a VLAN sub-interface, or the bridge itself. */
export function planInterface(plan: AddressPlan, bridge = 'bridge'): string {
  return plan.vlanId ? plan.vlanName || `${bridge}-vlan${plan.vlanId}` : bridge;
}

/**
 * What's wrong with a name for the management VLAN interface, or null. The
 * dialog shows the same rule. Commas and quotes are left out because RouterOS
 * lists interfaces by name, separated by commas.
 */
export function vlanNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_](?:[A-Za-z0-9_ .:@+()/-]{0,61}[A-Za-z0-9_)])?$/.test(name)) {
    return 'The VLAN interface name can have letters, digits, spaces and _ . : @ + - / ( ), up to 63 characters';
  }
  return null;
}

export function validatePlan(plan: AddressPlan): AddressVerdict {
  if (plan.vlanId !== undefined) {
    if (!Number.isInteger(plan.vlanId) || plan.vlanId < 1 || plan.vlanId > 4094) {
      return { ok: false, reason: `VLAN ${plan.vlanId} is not in the valid range 1–4094` };
    }
    if (plan.vlanName) {
      const problem = vlanNameProblem(plan.vlanName);
      if (problem) return { ok: false, reason: problem };
    }
  }
  if (plan.mode === 'static') {
    if (!isIpv4(plan.address)) return { ok: false, reason: `${plan.address} is not a valid IPv4 address` };
    if (!isIpv4(plan.gateway)) return { ok: false, reason: 'a gateway is required for a static address' };
    if (!Number.isInteger(plan.prefix) || plan.prefix < 8 || plan.prefix > 30) {
      return { ok: false, reason: `prefix /${plan.prefix} is out of range` };
    }
    if (!sameSubnet(plan.address, plan.gateway, plan.prefix)) {
      // Catches the old `.1` assumption when it happens to be wrong.
      return {
        ok: false,
        reason: `gateway ${plan.gateway} is not reachable from ${plan.address}/${plan.prefix}`,
      };
    }
    // With the real prefix (outside review C9): 10.0.1.0 is a host on a /16
    // and 10.0.0.127 is the broadcast of a /25.
    const role = hostRole(plan.address, plan.prefix);
    if (role === 'network') return { ok: false, reason: `that is the network address of its /${plan.prefix}` };
    if (role === 'broadcast') return { ok: false, reason: `that is the broadcast address of its /${plan.prefix}` };
  }
  return { ok: true };
}

/**
 * The REST calls that give a factory device its permanent addressing.
 *
 * Still additive: nothing here removes the factory address, so a plan that
 * turns out to be wrong — a VLAN the uplink does not actually carry, say —
 * leaves the device exactly as reachable as it was. The factory address is
 * dropped later, and only once the new path has been proven to work.
 */
export function buildPlanOps(opts: {
  plan: AddressPlan;
  bridge?: string;
  identity?: string;
  /** Interface lists the bridge is in (LAN, on the factory config), from `bridgeLists`. */
  bridgeLists?: string[];
}): RestOp[] {
  const bridge = opts.bridge || 'bridge';
  const iface = planInterface(opts.plan, bridge);
  const ops: RestOp[] = [];

  if (opts.plan.vlanId) {
    // Management on a tagged VLAN needs a sub-interface to hang the address on.
    // This only works if the uplink already carries that VLAN tagged; if it does
    // not, verification fails and the factory address is still there.
    ops.push({
      method: 'put',
      path: 'interface/vlan',
      body: {
        name: iface,
        'vlan-id': String(opts.plan.vlanId),
        interface: bridge,
        comment: ADOPTED_COMMENT,
      },
      describe: `create VLAN ${opts.plan.vlanId} interface on ${bridge}`,
    });
    // The factory firewall only lets in management from the LAN list, which
    // the bridge is in but a new VLAN interface isn't: without this the
    // device answers ping on its new address and drops everything else (#633).
    for (const list of opts.bridgeLists ?? []) {
      ops.push({
        method: 'put',
        path: 'interface/list/member',
        body: { list, interface: iface, comment: ADOPTED_COMMENT },
        describe: `add ${iface} to the ${list} interface list`,
      });
    }
  }

  if (opts.plan.mode === 'dhcp') {
    ops.push({
      method: 'put',
      path: 'ip/dhcp-client',
      body: {
        interface: iface,
        disabled: 'false',
        'add-default-route': 'yes',
        'use-peer-dns': 'yes',
        comment: ADOPTED_COMMENT,
      },
      describe: `request a DHCP lease on ${iface}`,
    });
  } else {
    ops.push({
      method: 'put',
      path: 'ip/address',
      body: {
        address: `${stripPrefix(opts.plan.address)}/${opts.plan.prefix}`,
        interface: iface,
        comment: ADOPTED_COMMENT,
      },
      describe: `add ${stripPrefix(opts.plan.address)}/${opts.plan.prefix} on ${iface}`,
    });
    ops.push({
      method: 'put',
      path: 'ip/route',
      body: { 'dst-address': '0.0.0.0/0', gateway: opts.plan.gateway, comment: ADOPTED_COMMENT },
      describe: `add default route via ${opts.plan.gateway}`,
    });
  }

  if (opts.identity?.trim()) {
    ops.push({
      method: 'post',
      path: 'system/identity/set',
      body: { name: opts.identity.trim() },
      describe: `set identity to ${opts.identity.trim()}`,
    });
  }
  return ops;
}

/**
 * The interface lists the bridge is a member of, from `/interface/list/member`,
 * so a management VLAN on it can be put in the same ones (#633). Dynamic and
 * disabled rows don't count, and nor do the built-in lists (`all`, `none`,
 * `dynamic`, `static`), which can't have members added.
 */
export function bridgeLists(rows: { list?: string; interface?: string; dynamic?: string; disabled?: string }[], bridge = 'bridge'): string[] {
  const builtin = new Set(['all', 'none', 'dynamic', 'static']);
  const lists = rows
    .filter((r) => r.interface === bridge && r.list && r.dynamic !== 'true' && r.disabled !== 'true' && !builtin.has(r.list))
    .map((r) => r.list as string);
  return [...new Set(lists)];
}

/**
 * Pull the leased address out of `/ip/dhcp-client`.
 *
 * With DHCP the manager does not know where the device landed until it asks,
 * so the address has to be read back before the device can be registered.
 */
export function leasedAddress(rows: { address?: string; status?: string; interface?: string }[]): string | null {
  for (const r of rows) {
    if (r.status && r.status !== 'bound') continue;
    const bare = stripPrefix(r.address || '');
    if (isIpv4(bare)) return bare;
  }
  return null;
}

export interface ConflictCheck {
  /** Nothing answered, so the address appears usable. */
  free: boolean;
  reason?: string;
}

/**
 * Decide whether an address is free from what the jump host can see.
 *
 * Both inputs are needed, because neither settles it alone. Probing the
 * reference network, 192.168.0.64 answered ping while absent from ARP — a host
 * that had not spoken recently enough to be cached. Trusting ARP alone would
 * have handed a switch a duplicate address.
 *
 * But presence in the ARP table is *not* the question. RouterOS records failed
 * resolutions too:
 *
 *     address=192.168.0.64  mac-address=D8:9E:...  status=stale   complete=true
 *     address=192.168.0.61                         status=failed  complete=false
 *
 * The second entry exists precisely because nothing answered — it is evidence
 * the address is free, and reading it as occupancy is self-defeating: the ping
 * this function performs *creates* that entry, so a second check of a free
 * address would refuse it. Observed exactly that way, having probed an address
 * and then been unable to use it.
 *
 * So only a completed entry, one that actually resolved to a MAC, counts.
 */
export function judgeConflict(opts: {
  /** An ARP entry that resolved to a MAC. Failed lookups do not count. */
  arpResolved: boolean;
  pingReplies: number;
}): ConflictCheck {
  if (opts.arpResolved) return { free: false, reason: 'another host is answering ARP for this address' };
  if (opts.pingReplies > 0) {
    return { free: false, reason: 'something replied to ping at this address, though it is not in ARP' };
  }
  return { free: true };
}

/** Did this ARP row actually resolve, or is it a record of failure? */
export function arpRowResolved(row: { 'mac-address'?: string; complete?: string; status?: string }): boolean {
  if ((row.complete || '').toLowerCase() === 'false') return false;
  if ((row.status || '').toLowerCase() === 'failed') return false;
  return !!(row['mac-address'] || '').trim();
}
