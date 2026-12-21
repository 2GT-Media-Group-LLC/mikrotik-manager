/**
 * MLAG configuration checks (Discussion #85): what MikroTik's MLAG guide asks
 * of a switch's setup, as opposed to the live health in utils/mlag.ts (#376).
 *
 * Two kinds:
 * - one switch on its own, for Config Health (mlagConfigFindings), from the
 *   Change Guard snapshot it already reads;
 * - the two peers side by side, for the MLAG page (mlagPairConfigFindings),
 *   from each MLAG bond's settings the slow poll stores (mlagBondConfigs).
 *
 * Every rule cites the RouterOS 7 MLAG guide:
 * https://manual.mikrotik.com/docs/high-availability-solutions/multi-chassis-link-aggregation-group/
 * Pure, so each is tested without a device.
 */
import type { ConfigFinding } from '../services/changeGuard/configHealth';
import { expandVlanIds } from './vlan';
import type { MlagFinding } from './mlag';

type Row = Record<string, string>;

export const MLAG_DOC = 'https://manual.mikrotik.com/docs/high-availability-solutions/multi-chassis-link-aggregation-group/';

/** What the checks read; a subset of the Change Guard snapshot. */
export interface MlagConfigSnapshot {
  bridges: Row[];
  bridgePorts: Row[];
  bridgeVlans: Row[];
  bonds: Row[];
  switches?: Row[];
}

const on = (v: string | undefined) => v === 'true' || v === 'yes';
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const peerPortOf = (br: Row) => (br['mlag-peer-port'] && br['mlag-peer-port'] !== 'none' ? br['mlag-peer-port'] : null);

/** The bridges with MLAG on: those with a peer port. */
export function mlagBridges(snap: Pick<MlagConfigSnapshot, 'bridges'>): Row[] {
  return (snap.bridges ?? []).filter((b) => !on(b['disabled']) && peerPortOf(b));
}

/** Bonds with an mlag-id: the dual-connected ones. */
const mlagBonds = (snap: MlagConfigSnapshot) =>
  snap.bonds.filter((b) => !on(b['disabled']) && b['mlag-id'] && b['mlag-id'] !== 'none' && Number.isInteger(Number(b['mlag-id'])));

/**
 * The VLANs a port is configured in on a bridge, tagged and untagged. This reads
 * tagged/untagged, not current-tagged/current-untagged: RouterOS 7.25 leaves an
 * inactive port (a peer link that's down, a bond without its LACP partner) out of
 * the current-* lists, which would read as missing VLANs. Dynamic rows carry the
 * port in untagged too.
 */
function portVlans(snap: MlagConfigSnapshot, bridge: string, port: string): { tagged: number[]; untagged: number[] } {
  const tagged = new Set<number>();
  const untagged = new Set<number>();
  for (const r of snap.bridgeVlans) {
    if (r['bridge'] !== bridge || on(r['disabled'])) continue;
    const ids = expandVlanIds(r['vlan-ids']);
    if (list(r['tagged']).includes(port)) ids.forEach((v) => tagged.add(v));
    if (list(r['untagged']).includes(port)) ids.forEach((v) => untagged.add(v));
  }
  // The port's PVID makes it an untagged member even before RouterOS has
  // added its dynamic entry.
  const bp = snap.bridgePorts.find((p) => p['bridge'] === bridge && p['interface'] === port && !on(p['disabled']));
  const pvid = Number(bp?.['pvid']);
  if (bp && bp['frame-types'] !== 'admit-only-vlan-tagged' && Number.isInteger(pvid) && pvid >= 1 && pvid <= 4094) untagged.add(pvid);
  const sort = (s: Set<number>) => [...s].sort((a, b) => a - b);
  return { tagged: sort(tagged), untagged: sort(untagged) };
}

/** The VLANs on the bridge's MLAG bonds that the peer port isn't tagged in. */
export function peerPortMissingVlans(snap: MlagConfigSnapshot, bridge: Row): number[] {
  const peer = peerPortOf(bridge)!;
  const onBonds = new Set<number>();
  for (const b of mlagBonds(snap)) {
    const v = portVlans(snap, bridge['name'], b['name']);
    [...v.tagged, ...v.untagged].forEach((x) => onBonds.add(x));
  }
  const tagged = new Set(portVlans(snap, bridge['name'], peer).tagged);
  return [...onBonds].filter((v) => !tagged.has(v)).sort((a, b) => a - b);
}

/** One switch's MLAG setup, for Config Health. Nothing on a switch without MLAG. */
export function mlagConfigFindings(snap: MlagConfigSnapshot): ConfigFinding[] {
  const out: ConfigFinding[] = [];
  const bridges = mlagBridges(snap);
  if (!bridges.length) return out;

  // "When using MLAG, L3 hardware offloading must be disabled on the whole
  // switch (/interface/ethernet/switch/set 0 l3-hw-offloading=no). Setting
  // l3-hw-offloading=no on individual switch ports is not sufficient."
  for (const chip of snap.switches ?? []) {
    if (!on(chip['l3-hw-offloading'])) continue;
    const name = chip['name'] || 'switch1';
    out.push({
      rule: 'mlag-l3-hw-offload',
      fingerprint: `mlag-l3-hw-offload:${name}`,
      severity: 'critical',
      title: `L3 hardware offloading is on with MLAG: ${name}`,
      detail: `MikroTik's MLAG guide says MLAG doesn't work with L3 hardware offloading, and that it must be off for the `
        + 'whole switch: turning it off on single ports isn\u2019t enough.',
      remediation: `Turn it off: /interface/ethernet/switch set ${name} l3-hw-offloading=no. Routing between VLANs then `
        + 'runs on the CPU.',
      docUrl: MLAG_DOC,
      objects: [name],
    });
  }

  for (const br of bridges) {
    const name = br['name'];
    const peer = peerPortOf(br)!;
    const ports = snap.bridgePorts.filter((p) => p['bridge'] === name && !on(p['disabled']));

    // The guide's setup step: "Set up the bridge interface with vlan-filtering
    // enabled", and the peer port forwards a VLAN only as a member of it.
    if (!on(br['vlan-filtering'])) {
      out.push({
        rule: 'mlag-vlan-filtering-off',
        fingerprint: `mlag-vlan-filtering-off:${name}`,
        severity: 'warning',
        title: `VLAN filtering is off on MLAG bridge ${name}`,
        detail: 'MikroTik\u2019s MLAG setup turns VLAN filtering on: the peer port forwards a VLAN between the peers only '
          + 'as a tagged member of it, and the MLAG bonds\u2019 VLANs are set in the bridge VLAN table.',
        remediation: `Set the bridge VLAN table up (the peer port tagged in every VLAN the MLAG bonds carry), then `
          + `/interface/bridge set ${name} vlan-filtering=yes. Turning it on before the table is right cuts traffic.`,
        docUrl: MLAG_DOC,
        objects: [name],
      });
    }

    // "Next, add the necessary interfaces to the bridge": the peer port and the bonds.
    if (!ports.some((p) => p['interface'] === peer)) {
      out.push({
        rule: 'mlag-peer-port-not-in-bridge',
        fingerprint: `mlag-peer-port-not-in-bridge:${name}:${peer}`,
        severity: 'critical',
        title: `MLAG peer port ${peer} isn\u2019t a port of bridge ${name}`,
        detail: `Bridge ${name} names ${peer} as its MLAG peer port, but ${peer} isn\u2019t in the bridge, so nothing is `
          + 'forwarded or synced between the peers over it.',
        remediation: `Add it: /interface/bridge port add bridge=${name} interface=${peer} frame-types=admit-only-vlan-tagged, `
          + 'and tag it in the MLAG bonds\u2019 VLANs.',
        docUrl: MLAG_DOC,
        objects: [name, peer],
      });
    } else {
      // "Keep the untagged VLAN used by the peer ports separate from the rest
      // of your network, either by assigning a dedicated untagged VLAN (using
      // pvid), or by setting the peer port to only allow VLAN tagged frames."
      const bp = ports.find((p) => p['interface'] === peer)!;
      const pvid = bp['pvid'] || '1';
      const shared = bp['frame-types'] !== 'admit-only-vlan-tagged'
        && ports.some((p) => p['interface'] !== peer && (p['pvid'] || '1') === pvid && p['frame-types'] !== 'admit-only-vlan-tagged');
      if (shared) {
        out.push({
          rule: 'mlag-peer-port-untagged-shared',
          fingerprint: `mlag-peer-port-untagged-shared:${name}:${peer}`,
          severity: 'info',
          title: `MLAG peer port ${peer} shares untagged VLAN ${pvid} with other ports`,
          detail: `The peer port takes untagged frames in VLAN ${pvid}, the same VLAN other ports of ${name} put their `
            + 'untagged traffic in. MikroTik recommends keeping the peer port\u2019s untagged VLAN apart from the rest of '
            + 'the network.',
          remediation: `Let the peer port take tagged frames only: /interface/bridge port set [find interface=${peer}] `
            + 'frame-types=admit-only-vlan-tagged (or give it a PVID no other port uses).',
          docUrl: MLAG_DOC,
          objects: [name, peer, pvid],
        });
      }

      // "All VLANs used for bridge slave ports must also be configured as
      // tagged VLANs for peer-port, so that peer-port is a member of those
      // VLANs and can forward data." Judged for the MLAG bonds' VLANs: those
      // span both peers by definition.
      const missing = on(br['vlan-filtering']) ? peerPortMissingVlans(snap, br) : [];
      if (missing.length) {
        out.push({
          rule: 'mlag-peer-port-missing-vlans',
          fingerprint: `mlag-peer-port-missing-vlans:${name}:${peer}`,
          severity: 'warning',
          title: `MLAG peer port ${peer} isn\u2019t tagged in VLAN ${missing.join(', ')}`,
          detail: `The MLAG bonds on ${name} carry VLAN ${missing.join(', ')}, but the peer port isn\u2019t a tagged member, `
            + 'so traffic in it isn\u2019t forwarded between the peers and its hosts aren\u2019t synced. A client reaches '
            + 'only what is on the switch its link happens to hash to.',
          remediation: `Tag ${peer} in VLAN ${missing.join(', ')} in the bridge VLAN table on both peers.`,
          docUrl: MLAG_DOC,
          objects: [name, peer, ...missing.map(String)],
        });
      }
    }
  }

  const bridgeNames = new Set(bridges.map((b) => b['name']));
  for (const b of mlagBonds(snap)) {
    const bond = b['name'];
    const id = b['mlag-id'];
    const port = snap.bridgePorts.find((p) => p['interface'] === bond && !on(p['disabled']));
    // A bond in some other, non-MLAG bridge isn't this check's business.
    if (port && !bridgeNames.has(port['bridge'])) continue;
    // "Use mode=802.3ad (LACP)": the peers share one LACP system ID.
    if (b['mode'] && b['mode'] !== '802.3ad') {
      out.push({
        rule: 'mlag-bond-not-lacp',
        fingerprint: `mlag-bond-not-lacp:${bond}`,
        severity: 'critical',
        title: `MLAG bond ${bond} (mlag-id ${id}) is ${b['mode']}, not 802.3ad`,
        detail: 'MLAG makes the two peers look like one LACP partner, so a dual-connected bond has to run LACP '
          + '(802.3ad) on both peers and on the device at the other end.',
        remediation: `/interface/bonding set ${bond} mode=802.3ad, on both peers, with LACP on the client too.`,
        docUrl: MLAG_DOC,
        objects: [bond, id],
      });
    }
    // "Next, add the necessary interfaces to the bridge": the bonds too.
    if (!port) {
      const name = bridges[0]['name'];
      out.push({
        rule: 'mlag-bond-not-in-bridge',
        fingerprint: `mlag-bond-not-in-bridge:${bond}`,
        severity: 'warning',
        title: `MLAG bond ${bond} (mlag-id ${id}) isn\u2019t in a bridge`,
        detail: `${bond} has an mlag-id, but it isn\u2019t a bridge port, so it isn\u2019t switched or synced with the peer.`,
        remediation: `/interface/bridge port add bridge=${name} interface=${bond}, with its PVID and VLANs as on the other peer.`,
        docUrl: MLAG_DOC,
        objects: [bond, id, name],
      });
    }
    // "Set the 1-second LACPDU transmission rate", "to speed up LACP link establishment".
    // Only LACP bonds send LACPDUs; RouterOS keeps lacp-rate on the others too.
    if (b['lacp-rate'] === '30secs' && (!b['mode'] || b['mode'] === '802.3ad')) {
      out.push({
        rule: 'mlag-lacp-rate-slow',
        fingerprint: `mlag-lacp-rate-slow:${bond}`,
        severity: 'info',
        title: `MLAG bond ${bond} (mlag-id ${id}) sends LACP every 30 seconds`,
        detail: 'MikroTik\u2019s MLAG setup uses lacp-rate=1sec, so a bond comes up, and notices a dead link, in seconds '
          + 'rather than up to a minute and a half.',
        remediation: `/interface/bonding set ${bond} lacp-rate=1sec, on both peers (and on the client, if it can).`,
        docUrl: MLAG_DOC,
        objects: [bond, id],
      });
    }
  }
  return out;
}

// ─── The two peers side by side (MLAG page) ──────────────────────────────────

/** An MLAG bond's settings that both peers should agree on, as the slow poll stores them. */
export interface MlagBondConfig {
  mode: string | null;
  lacpRate: string | null;
  pvid: number | null;
  tagged: number[];
  untagged: number[];
  /** Bridge port spanning-tree settings: priority, path-cost, edge. */
  stpPriority: string | null;
  pathCost: string | null;
  edge: string | null;
}

/** Each MLAG bond's settings on a bridge, by bond name. */
export function mlagBondConfigs(snap: MlagConfigSnapshot, bridge: string): Map<string, MlagBondConfig> {
  const out = new Map<string, MlagBondConfig>();
  for (const b of mlagBonds(snap)) {
    const bp = snap.bridgePorts.find((p) => p['bridge'] === bridge && p['interface'] === b['name']);
    if (!bp) continue;
    const v = portVlans(snap, bridge, b['name']);
    const pvid = Number(bp['pvid']);
    out.set(b['name'], {
      mode: b['mode'] || null,
      lacpRate: b['lacp-rate'] || null,
      pvid: Number.isInteger(pvid) ? pvid : null,
      tagged: v.tagged,
      untagged: v.untagged,
      stpPriority: bp['priority'] || null,
      pathCost: bp['path-cost'] || null,
      edge: bp['edge'] || null,
    });
  }
  return out;
}

export interface PairSide {
  device_name: string;
  /** The bridge's own STP priority, e.g. "0x1000". */
  bridgePriority: string | null;
  /** mlag-id → that bond's stored settings. */
  bonds: Map<number, MlagBondConfig>;
}

const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

/** Settings the two peers should share, compared. Only what both report. */
export function mlagPairConfigFindings(a: PairSide, b: PairSide): MlagFinding[] {
  const f: MlagFinding[] = [];
  // "Make sure both MLAG nodes use the same priority value" (the bridge's STP priority).
  if (a.bridgePriority && b.bridgePriority && a.bridgePriority !== b.bridgePriority) {
    f.push({ severity: 'warning', code: 'bridge-priority',
      text: `The bridge priority differs: ${a.bridgePriority} on ${a.device_name}, ${b.bridgePriority} on ${b.device_name}. MikroTik's MLAG guide says both peers use the same one.` });
  }
  for (const [id, x] of a.bonds) {
    const y = b.bonds.get(id);
    if (!y) continue;
    // "Use the same STP priority and the same STP configuration (e.g.
    // path-cost, priority, edge) on dual-connected bridge ports on both nodes."
    const stp: string[] = [];
    if (x.stpPriority && y.stpPriority && x.stpPriority !== y.stpPriority) stp.push(`priority ${x.stpPriority} / ${y.stpPriority}`);
    if (x.pathCost && y.pathCost && x.pathCost !== y.pathCost) stp.push(`path-cost ${x.pathCost} / ${y.pathCost}`);
    if (x.edge && y.edge && x.edge !== y.edge) stp.push(`edge ${x.edge} / ${y.edge}`);
    if (stp.length) {
      f.push({ severity: 'warning', code: 'bond-stp',
        text: `mlag-id ${id}: its spanning-tree port settings differ (${stp.join(', ')}, ${a.device_name} / ${b.device_name}). The guide asks for the same on both peers.` });
    }
    // The client's LACP spreads flows over both peers, so a VLAN on one half
    // only is lost for every flow hashed to the other; the guide sets the
    // same PVID and VLANs on both.
    if (x.pvid != null && y.pvid != null && x.pvid !== y.pvid) {
      f.push({ severity: 'critical', code: 'bond-pvid',
        text: `mlag-id ${id}: untagged traffic goes to VLAN ${x.pvid} on ${a.device_name} but VLAN ${y.pvid} on ${b.device_name}, so it lands in a different VLAN depending on the link.` });
    }
    if (!same(x.tagged, y.tagged)) {
      const onlyA = x.tagged.filter((v) => !y.tagged.includes(v));
      const onlyB = y.tagged.filter((v) => !x.tagged.includes(v));
      const parts = [onlyA.length && `VLAN ${onlyA.join(', ')} only on ${a.device_name}`, onlyB.length && `VLAN ${onlyB.join(', ')} only on ${b.device_name}`].filter(Boolean);
      f.push({ severity: 'warning', code: 'bond-vlans',
        text: `mlag-id ${id}: the tagged VLANs differ (${parts.join('; ')}). Flows hashed to the peer without the VLAN are dropped.` });
    }
    if (x.lacpRate && y.lacpRate && x.lacpRate !== y.lacpRate && x.mode === '802.3ad' && y.mode === '802.3ad') {
      f.push({ severity: 'warning', code: 'bond-lacp-rate',
        text: `mlag-id ${id}: lacp-rate is ${x.lacpRate} on ${a.device_name} but ${y.lacpRate} on ${b.device_name}.` });
    }
  }
  return f;
}
