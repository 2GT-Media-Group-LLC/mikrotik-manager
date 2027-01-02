/**
 * Topology graph construction.
 *
 * Extracted from the route handler so the graph rules can be exercised against
 * fixtures — the logic is subtle, order-dependent, and its failure mode is a
 * plausible-looking map rather than an error.
 *
 * ## Identifier uniqueness, and why it matters
 *
 * Neighbour discovery gives us four ways to name the far end of a link: a resolved
 * managed device id, a MAC address, an IP address, and a system identity. Only the
 * first two are unique across a fleet. **IP addresses and identities are unique only
 * within a broadcast domain.**
 *
 * Treating them as globally unique fabricates links between physically separate
 * networks: an installation with several disconnected segments that each reuse
 * `10.2.0.0/24` and each name their management VLAN the same thing will see devices
 * in segment A joined to devices in segment C, because both segments contain a
 * `10.2.0.1` (github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/90).
 *
 * The defence is to detect identifiers that demonstrably are not unique and refuse
 * to merge on them, rather than to invent a notion of "segment" the data cannot
 * support (the reporting installation uses the same VLAN name everywhere, so even
 * the VLAN is not a discriminator). An ambiguous identifier is scoped to the device
 * that reported it, so it still deduplicates that device's own view while never
 * joining two devices together.
 */

export interface TopoDevice {
  id: number;
  name: string;
  ip_address: string;
  ip_addresses_jsonb?: unknown;
  [key: string]: unknown;
}

export interface LinkRow {
  id: number;
  from_device_id: number | null;
  from_interface: string | null;
  to_interface: string | null;
  to_device_id: number | null;
  neighbor_address: string | null;
  neighbor_identity: string | null;
  neighbor_platform: string | null;
  neighbor_mac: string | null;
  stp_role: string | null;
  /**
   * On a merged cable whose role is root, which end's root port it is: the
   * canonical row keeps the lower device id as "from", whichever end that is,
   * so the role alone doesn't say which way the cable leads to the root.
   */
  root_end?: 'from' | 'to' | 'both';
  stp_state: string | null;
  bridge_name: string | null;
  neighbor_caps: string | null;
  /** LLDP system description, when the neighbour sent one (#367). */
  neighbor_description?: string | null;
  link_type: string | null;
  discovered_by: string | null;
  from_device_name: string | null;
  to_device_name: string | null;
  /**
   * The RouterOS type of the reporting port (ether, vlan, bond, wg...), when
   * the port is in the device's interface list. Lets the map tell a cable
   * from a VLAN or a tunnel (#367).
   */
  from_interface_type?: string | null;
  /** The bond the reporting port is a member of on its own device (#367). */
  from_interface_bond?: string | null;
  /** The interface RouterOS reported the neighbour on, when from_interface was worked out from it (#676). */
  from_interface_via?: string | null;
  /** The reporting port's own MAC: the one its LLDP frames go out from (Discussion #85). */
  from_interface_mac?: string | null;
  /** The unmanaged node at the far end, when the link names it (OSPF, #373). */
  external_id?: string | null;
  /** OSPF adjacency state (#373): a lost one stays on the map, marked down. */
  link_state?: 'up' | 'down' | null;
  /** Set when the neighbor is a host (ExternalNode.host): its node's id, for the links table (#750). */
  host_id?: string;
}

export interface ManualLinkRow {
  id: number;
  from_device_id: number;
  to_device_id: number;
  label: string | null;
  from_name: string;
  to_name: string;
}

export interface ExternalNode {
  id: string;
  name: string;
  address: string;
  platform: string;
  mac: string;
  caps: string;
  /** Its LLDP system description: how a Cisco AP that calls itself only "Cisco" is told from a switch (#367). */
  description: string;
  /**
   * Sent no system name and no capabilities: a computer whose network card
   * speaks LLDP, rather than a switch or an AP (#367). The map groups these.
   */
  host: boolean;
}

export interface SegConn { src: string; dst: string; port: string; }

export interface TopologyGraph {
  links: LinkRow[];
  externalNodes: ExternalNode[];
  segConns: SegConn[];
  /**
   * Identifiers found on more than one device or neighbour. Surfaced so the cause
   * of a sparser-than-expected map is inspectable rather than mysterious.
   */
  ambiguous: { addresses: string[]; identities: string[] };
}

const PROTO_RANK: Record<string, number> = { lldp: 0, cdp: 1, mndp: 2 };
const protoRank = (p: string | null) => PROTO_RANK[p ?? ''] ?? 3;

const stripCidr = (a: string) => { const i = a.indexOf('/'); return i === -1 ? a : a.slice(0, i); };
const normIp = (a: string) => stripCidr(a.trim()).toLowerCase();
const normId = (s: string) => s.trim().toLowerCase();

/** Every address a managed device answers on, normalised. */
function deviceAddresses(d: TopoDevice): string[] {
  const out: string[] = [];
  if (d.ip_address) out.push(normIp(d.ip_address));
  if (Array.isArray(d.ip_addresses_jsonb)) {
    for (const entry of d.ip_addresses_jsonb) {
      const raw = typeof entry === 'object' && entry && 'address' in entry
        ? String((entry as { address?: string }).address || '') : '';
      const k = normIp(raw);
      if (k) out.push(k);
    }
  }
  return out.filter(Boolean);
}

/**
 * Identify addresses and identities that cannot be trusted to name one thing.
 *
 * This drives two decisions only: whether an address may resolve to a managed
 * device (Step 2), and whether it may mark a neighbour as already covered by LLDP
 * (Step 3). Both ask the same question — does this address identify exactly one
 * device across the whole fleet?
 *
 * Two signals answer it:
 *  - more than one managed device claims the address
 *  - sightings of the address disagree about the neighbour's identity, which means
 *    at least two different devices answer to it
 *
 * Deliberately NOT a signal: seeing the address with more than one MAC. A switch
 * assigns a MAC per port, so a device with two uplinks is legitimately reported as
 * `F4:1E:57:51:74:0E` from one neighbour and `…:0F` from another. Treating that as a
 * conflict would refuse to resolve ordinary multi-port hardware — observed on a real
 * fleet, where all three sightings agreed on the identity `2GT-NW-100G`.
 */
export function findAmbiguousIdentifiers(
  devices: TopoDevice[],
  links: LinkRow[]
): { addresses: Set<string>; identities: Set<string> } {
  const addrDevices = new Map<string, Set<number>>();
  const addrIdentities = new Map<string, Set<string>>();
  const identDevices = new Map<string, Set<number>>();

  const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => {
    const s = m.get(k) ?? new Set<V>();
    s.add(v);
    m.set(k, s);
  };

  for (const d of devices) {
    for (const a of deviceAddresses(d)) add(addrDevices, a, d.id);
    if (d.name) add(identDevices, normId(d.name), d.id);
  }

  for (const l of links) {
    if (!l.neighbor_address || !l.neighbor_identity) continue;
    add(addrIdentities, normIp(l.neighbor_address), normId(l.neighbor_identity));
  }

  const addresses = new Set<string>();
  for (const [a, s] of addrDevices) if (s.size > 1) addresses.add(a);
  for (const [a, s] of addrIdentities) if (s.size > 1) addresses.add(a);

  const identities = new Set<string>();
  for (const [i, s] of identDevices) if (s.size > 1) identities.add(i);

  return { addresses, identities };
}

/**
 * A stable name for the far end of a link.
 *
 * A resolved device id or a MAC identifies hardware, and hardware is unique — those
 * keys are global. An address or a bare identity is not proof of identity at all, so
 * those keys are always scoped to the device that reported them. Two devices that
 * each see "10.2.0.1" therefore describe two neighbours unless a MAC says otherwise.
 *
 * This costs nothing in practice: RouterOS neighbour discovery reports a MAC for
 * MNDP and CDP alike, so genuinely shared segments still merge on the MAC. Where a
 * MAC really is missing we degrade to one node per reporting device — visibly
 * duplicated, which an operator can reason about, rather than a fabricated adjacency
 * between networks that cannot reach each other.
 */
function makeNeighborKey() {
  return (l: LinkRow): string | null => {
    if (l.to_device_id) return `d:${l.to_device_id}`;
    if (l.neighbor_mac) return `m:${l.neighbor_mac.toLowerCase()}`;
    const scope = `@${l.from_device_id ?? '?'}`;
    if (l.neighbor_address) return `a:${normIp(l.neighbor_address)}${scope}`;
    if (l.neighbor_identity) return `i:${normId(l.neighbor_identity)}${scope}`;
    return null;
  };
}

export function buildTopology(
  devices: TopoDevice[],
  allLinks: LinkRow[],
  manualLinks: ManualLinkRow[],
  deviceMacs: { device_id: number; mac_address: string }[] = []
): TopologyGraph {
  // Only devices in view (a site, or a site-limited account) may be drawn.
  // A link to a device outside the view becomes an external neighbour rather
  // than an edge to a node that isn't on the map; a link reported by a device
  // outside the view is dropped (outside review J6).
  const inView = new Set(devices.map((d) => d.id));
  allLinks = allLinks
    .filter((l) => l.from_device_id == null || inView.has(l.from_device_id))
    .map((l) => (l.to_device_id != null && !inView.has(l.to_device_id)
      ? { ...l, to_device_id: null, to_device_name: null, neighbor_identity: l.neighbor_identity ?? l.to_device_name }
      : l));

  const amb = findAmbiguousIdentifiers(devices, allLinks);
  const neighborKey = makeNeighborKey();

  // ── Step 0: Resolve neighbours by MAC ──────────────────────────────────────
  //
  // Runs before everything else because a MAC identifies hardware and is unique
  // fleet-wide, which no other neighbour field is. It also covers the case address
  // matching cannot: a trunk port carries no IP, so LLDP across one reports a MAC
  // and an identity but no address. Those links stayed unresolved and rendered as
  // external nodes duplicating devices already on the map
  // (github.com/2GT-Media-Group-LLC/mikrotik-manager/issues/95).
  const macToDevice = new Map<string, { id: number; name: string }>();
  const deviceNames = new Map(devices.map((d) => [d.id, d.name]));
  for (const row of deviceMacs) {
    if (!row.mac_address) continue;
    const key = row.mac_address.toUpperCase();
    if (!macToDevice.has(key)) {
      macToDevice.set(key, { id: row.device_id, name: deviceNames.get(row.device_id) ?? '' });
    }
  }

  for (const link of allLinks) {
    if (link.to_device_id || !link.neighbor_mac) continue;
    const hit = macToDevice.get(link.neighbor_mac.toUpperCase());
    if (hit && hit.id !== link.from_device_id) {
      link.to_device_id = hit.id;
      link.to_device_name = hit.name || link.to_device_name;
    }
  }

  // ── Step 1: Per-(device, neighbor) best-protocol dedup ─────────────────────
  const bestByPair = new Map<string, LinkRow>();
  for (const link of allLinks) {
    if (!link.from_device_id) continue;
    const nk = neighborKey(link);
    if (!nk) continue;
    // Per port as well (J6): one neighbour seen on two ports is two cables.
    const key = `${link.from_device_id}::${link.from_interface ?? ''}::${nk}`;
    const existing = bestByPair.get(key);
    if (!existing || protoRank(link.link_type) < protoRank(existing.link_type)) {
      bestByPair.set(key, link);
    }
  }
  let links = Array.from(bestByPair.values());

  // ── Step 2: Resolve neighbor IP → managed device ───────────────────────────
  // Only unambiguous addresses may resolve. An address living on two devices tells
  // us nothing about which one a neighbour actually is, and guessing produces a
  // link between networks that cannot reach each other.
  const ipToDevice = new Map<string, { id: number; name: string }>();
  for (const d of devices) {
    for (const a of deviceAddresses(d)) {
      if (amb.addresses.has(a)) continue;
      if (!ipToDevice.has(a)) ipToDevice.set(a, { id: d.id, name: d.name });
    }
  }

  for (const link of links) {
    if (link.to_device_id) continue;
    const na = link.neighbor_address?.trim();
    if (!na || na.includes('%')) continue;
    const hit = ipToDevice.get(normIp(na));
    if (hit && hit.id !== link.from_device_id) {
      link.to_device_id = hit.id;
      link.to_device_name = hit.name;
    }
  }

  // ── Step 3: Build "LLDP-covered" neighbor set ───────────────────────────────
  // Suppress CDP/MNDP links to a neighbour LLDP already describes precisely. Only
  // globally unique identifiers may suppress: an ambiguous address would silence a
  // real link in another segment that merely reuses the same numbering.
  const lldpCoveredDeviceIds = new Set<number>();
  const lldpCoveredMacs = new Set<string>();
  const lldpCoveredAddresses = new Set<string>();

  for (const link of links) {
    if (link.link_type !== 'lldp') continue;
    if (link.to_device_id) lldpCoveredDeviceIds.add(link.to_device_id);
    if (link.neighbor_mac) lldpCoveredMacs.add(link.neighbor_mac.toLowerCase());
    if (link.neighbor_address) {
      const a = normIp(link.neighbor_address);
      if (!amb.addresses.has(a)) lldpCoveredAddresses.add(a);
    }
  }

  // Coverage only silences sightings on ports that see several neighbours,
  // where CDP and MNDP flooded across bridges are the likely source. A port
  // that sees exactly one neighbour is a cable, and dropping it because some
  // other device has LLDP to that neighbour hid real links (J6).
  //
  // Every neighbour counts, LLDP ones too, and the count is taken here, before
  // anything is dropped (#367). A port where LLDP names a switch is cabled to
  // that switch, and a device heard there over CDP or MNDP is behind it. Counted
  // after the covered sightings went, the last of those looked like the port's
  // only neighbour, and was drawn as a cable to a device it isn't cabled to.
  const neighboursOnPort = new Map<string, Set<string>>();
  for (const l of links) {
    if (!l.from_device_id) continue;
    const who = l.to_device_id ? `dev:${l.to_device_id}` : neighborKey(l);
    if (!who) continue;
    const pk = `${l.from_device_id}::${l.from_interface ?? ''}`;
    neighboursOnPort.set(pk, (neighboursOnPort.get(pk) ?? new Set<string>()).add(who));
  }
  const portNeighbourCount = (l: LinkRow) => neighboursOnPort.get(`${l.from_device_id}::${l.from_interface ?? ''}`)?.size ?? 0;

  const isLldpCovered = (link: LinkRow): boolean => {
    if (portNeighbourCount(link) < 2) return false;
    if (link.to_device_id && lldpCoveredDeviceIds.has(link.to_device_id)) return true;
    if (link.neighbor_mac && lldpCoveredMacs.has(link.neighbor_mac.toLowerCase())) return true;
    if (link.neighbor_address && lldpCoveredAddresses.has(normIp(link.neighbor_address))) return true;
    return false;
  };

  links = links.filter((l) => l.link_type === 'lldp' || !isLldpCovered(l));

  // ── Step 3b: The far end's port, as that device worked it out ──────────────
  // A neighbour names the interface it sent from, which over a VLAN is the
  // VLAN interface. A managed device that heard us over the same VLAN has
  // already worked out the port under it (#676), so its own report gives the
  // far end's port: the map shows cables between ports, not VLAN names.
  const lastSegment = (v: string) => v.slice(v.lastIndexOf('/') + 1);
  const resolvedPort = new Map<string, string>();
  for (const l of allLinks) {
    if (l.from_device_id && l.from_interface && l.from_interface_via) {
      resolvedPort.set(`${l.from_device_id}::${l.from_interface_via}`, l.from_interface);
    }
  }
  if (resolvedPort.size) {
    links = links.map((l) => {
      if (!l.to_device_id || !l.to_interface) return l;
      const port = resolvedPort.get(`${l.to_device_id}::${l.to_interface}`)
        ?? resolvedPort.get(`${l.to_device_id}::${lastSegment(l.to_interface)}`);
      return port ? { ...l, to_interface: port } : l;
    });
  }

  // ── Step 4: Merge reciprocal reports of the same cable ─────────────────────
  // Per physical link, not per device pair (J6): two cables between the same
  // switches are two links, and filling one cable's missing port from the
  // other's report paired ports that aren't connected. A reverse report
  // matches only if its ports agree with the forward one.
  const canonicalLldp: LinkRow[] = [];
  const used = new Set<LinkRow>();
  // LLDP gives the far end's port as "bridge/sfp28-2" or plain "sfp28-2";
  // the port is what is compared.
  const portOf = (v: string) => v.slice(v.lastIndexOf('/') + 1);
  const agrees = (a: string | null, b: string | null) => !a || !b || portOf(a) === portOf(b);
  // CDP can travel through a bridge. Only accept it as the reverse of LLDP
  // when both ends independently name both ports. Missing ports cannot match.
  const samePort = (local: string | null, reported: string | null) =>
    !!local?.trim() && !!reported && (local === reported || local === portOf(reported));
  const lldpReports = links.filter((l) => l.link_type === 'lldp');
  const cdpReports = links.filter((l) => l.link_type === 'cdp' && portNeighbourCount(l) === 1);

  for (const link of lldpReports) {
    if (used.has(link)) continue;
    if (!link.to_device_id) {
      canonicalLldp.push(link);
      continue;
    }
    used.add(link);
    const opposite = (r: LinkRow) => !used.has(r)
      && r.from_device_id === link.to_device_id && r.to_device_id === link.from_device_id;
    const reverse = lldpReports.find((r) => opposite(r)
      && agrees(r.from_interface, link.to_interface) && agrees(r.to_interface, link.from_interface))
      ?? cdpReports.find((r) => opposite(r)
        && samePort(r.from_interface, link.to_interface) && samePort(link.from_interface, r.to_interface));
    if (reverse) used.add(reverse);

    // Keep LLDP for a mixed pair. Between two LLDP reports the lower id wins.
    const forward = reverse?.link_type === 'lldp' && reverse.from_device_id! < link.from_device_id! ? reverse : link;
    const other = forward === link ? reverse : link;
    const canonical = { ...forward };
    if (!canonical.to_interface && other?.from_interface) canonical.to_interface = other.from_interface;
    if (!canonical.from_interface && other?.to_interface) canonical.from_interface = other.to_interface;
    // The cable's spanning-tree role is the more telling of its two ends: a port
    // that blocks is on one side only, and it was lost whenever that side was
    // the one merged away, so a redundant cable showed as forwarding (#147).
    const roles = [forward.stp_role, other?.stp_role];
    const blocked = roles.find((r) => r === 'alternate' || r === 'backup');
    if (blocked) { canonical.stp_role = blocked; canonical.stp_state = 'blocking'; }
    else if (roles.includes('root')) {
      canonical.stp_role = 'root';
      const fromRoot = forward.stp_role === 'root';
      const toRoot = other?.stp_role === 'root';
      canonical.root_end = fromRoot && toRoot ? 'both' : fromRoot ? 'from' : 'to';
    } else canonical.stp_role = canonical.stp_role ?? other?.stp_role ?? null;
    canonicalLldp.push(canonical);
  }

  links = [...canonicalLldp, ...links.filter((l) => l.link_type !== 'lldp' && !used.has(l))];

  // ── Step 5: Build external node map ────────────────────────────────────────
  // Keyed by the same neighbour key used everywhere else, so two unmanaged devices
  // that merely share an address in disconnected segments stay two nodes.
  const externalMap = new Map<string, ExternalNode>();
  const nameless = (l: LinkRow) => !l.neighbor_identity?.trim() && !l.neighbor_caps?.trim();
  for (const link of links) {
    if (link.to_device_id) continue;
    const key = neighborKey(link);
    if (!key) continue;
    const seen = externalMap.get(key);
    if (!seen) {
      externalMap.set(key, {
        id: `ext-${key.replace(/[^a-z0-9]/gi, '')}`,
        name: link.neighbor_identity || link.neighbor_address || 'Unknown',
        address: link.neighbor_address || '',
        platform: link.neighbor_platform || '',
        mac: link.neighbor_mac || '',
        caps: link.neighbor_caps || '',
        description: link.neighbor_description || '',
        host: nameless(link),
      });
    } else {
      // Any sighting with a name or capabilities makes it more than a host.
      if (!nameless(link)) seen.host = false;
      if (!seen.description && link.neighbor_description) seen.description = link.neighbor_description;
    }
  }

  // ── Step 6: Direct links only ──────────────────────────────────────────────
  // A port where CDP or MNDP sees several neighbours used to become a "shared
  // segment" node joined to all of them. MNDP is a broadcast, so on an ordinary
  // LAN one port sees half the network: the node described the broadcast
  // domain, not cabling, and tied the map in knots (#147). Only a port with a
  // single such neighbour is drawn as a link; anything else can be linked by hand.
  // "Single" is counted over every neighbour the port saw (#367): one that is
  // left alone only because the others were dropped as covered isn't a cable.
  const lldpLinks = links.filter((l) => l.link_type === 'lldp');
  const soloNonLldp = links.filter((l) => l.link_type !== 'lldp' && !!l.from_device_id && portNeighbourCount(l) < 2);
  const segConns: SegConn[] = [];

  // ── Step 6b: One cable per port of an unmanaged neighbour ──────────────────
  // RouterOS bridges forward LLDP, so a device can hear an unmanaged switch
  // through the rest of the network as if it were cabled to it (discussion
  // #85). The neighbour says which of its own ports each announcement left
  // from. When two managed devices name the same port, at most one of them is
  // the cable: the one whose port faces no other managed device is kept, and
  // one heard on a port that also faces managed devices (an uplink) is
  // dropped. Different ports can both be real and are left alone, as is a
  // group with no clear answer; "Hide link" is there for those.
  const facesManaged = new Set<string>();
  for (const l of links) {
    if (!l.to_device_id || !l.from_device_id) continue;
    if (l.from_interface) facesManaged.add(`${l.from_device_id}::${portOf(l.from_interface)}`);
    if (l.to_interface) facesManaged.add(`${l.to_device_id}::${portOf(l.to_interface)}`);
  }
  const onUplink = (l: LinkRow) => facesManaged.has(`${l.from_device_id}::${portOf(l.from_interface ?? '')}`);
  const byNeighbourPort = new Map<string, LinkRow[]>();
  for (const l of [...lldpLinks, ...soloNonLldp]) {
    if (l.to_device_id || !l.from_device_id || !l.to_interface) continue;
    const key = neighborKey(l);
    if (!key) continue;
    const k = `${key}|${portOf(l.to_interface).toLowerCase()}`;
    byNeighbourPort.set(k, [...(byNeighbourPort.get(k) ?? []), l]);
  }
  const heardThrough = new Set<LinkRow>();
  for (const group of byNeighbourPort.values()) {
    if (new Set(group.map((l) => l.from_device_id)).size < 2) continue;
    const edge = group.filter((l) => !onUplink(l));
    if (edge.length === 0 || edge.length === group.length) continue;
    group.filter(onUplink).forEach((l) => heardThrough.add(l));
  }
  const directLldp = lldpLinks.filter((l) => !heardThrough.has(l));
  const directNonLldp = soloNonLldp.filter((l) => !heardThrough.has(l));

  // Neighbours no remaining link reaches would float unconnected.
  const reached = new Set([...directLldp, ...directNonLldp].filter((l) => !l.to_device_id).map(neighborKey).filter(Boolean) as string[]);

  // ── Step 7: Manual links as synthetic rows ─────────────────────────────────
  const manualAsLinks: LinkRow[] = manualLinks.map((ml) => ({
    id: -ml.id,
    from_device_id: ml.from_device_id,
    from_interface: ml.label ?? null,
    to_interface: null,
    to_device_id: ml.to_device_id,
    neighbor_address: null,
    neighbor_identity: null,
    neighbor_platform: null,
    neighbor_mac: null,
    stp_role: null,
    stp_state: null,
    bridge_name: null,
    neighbor_caps: null,
    link_type: 'manual',
    discovered_by: null,
    from_device_name: ml.from_name,
    to_device_name: ml.to_name,
  }));

  // The links table goes by the same rule as the map for what is a host (#750).
  const markHost = (l: LinkRow): LinkRow => {
    const node = l.to_device_id ? undefined : externalMap.get(neighborKey(l) ?? '');
    return node?.host ? { ...l, host_id: node.id } : l;
  };

  return {
    links: [...[...directLldp, ...directNonLldp].map(markHost), ...manualAsLinks],
    externalNodes: [...externalMap.entries()].filter(([k]) => reached.has(k)).map(([, n]) => n),
    segConns,
    ambiguous: { addresses: [...amb.addresses], identities: [...amb.identities] },
  };
}
