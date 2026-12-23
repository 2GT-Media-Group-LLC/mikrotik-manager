import { FACTORY_ADDRESS, sameSubnet, stripPrefix, TEMP_COMMENT } from './adoption';
import { expandVlanIds, vlanMembership, type DeviceSnapshot, type ManagementPath, type RosRow } from '../services/changeGuard/pathModel';

/**
 * The port on the borrowed device that a new device is plugged into (#702).
 *
 * A factory device talks untagged. On a bridge with VLAN filtering that only
 * works when the port takes untagged frames and the borrowed device itself has
 * an interface in the VLAN they land in. On a hardened network neither is true:
 * trunks take tagged frames only, so the new device is seen (discovery isn't
 * filtered) and never reached.
 *
 * Then the port can be prepared for a few minutes, with a VLAN of its own that
 * exists only on this port and the borrowed device: untagged frames from the
 * new device go in there and nowhere else, so its factory DHCP server can't
 * reach the network, and no VLAN in use is touched. The port keeps its tagged
 * VLANs, which is how the new device answers on its management VLAN before the
 * port is put back.
 */

const yes = (v: string | undefined): boolean => v === 'true' || v === 'yes';

export type PortState =
  /** The new device can be reached as things are. */
  | 'ready'
  /** It can't, but the port can be prepared for it. */
  | 'prepare'
  /** It can't, and the port must not be changed. */
  | 'blocked';

export interface PortReport {
  state: PortState;
  port: string;
  bridge: string | null;
  /** Where the temporary address goes when the port is ready. */
  access: string | null;
  /** Why the new device can't be reached as things are. */
  reason: string | null;
  /** Why the port can't be prepared. */
  blocker: string | null;
  /** VLANs the port carries tagged: the ones the new device can be managed on. */
  taggedVlans: number[];
  /** The VLAN the port is given while it is prepared. */
  tempVlan: number | null;
}

/** Neighbours of the borrowed device on the same port, other than the new device. */
export interface PortNeighbour { name: string }

/** Free for a few minutes: in no VLAN row, VLAN interface or PVID on the device. */
export function freeVlan(snap: Pick<DeviceSnapshot, 'bridgeVlans' | 'vlanInterfaces' | 'bridgePorts' | 'bridges'>): number | null {
  const used = new Set<number>();
  for (const r of snap.bridgeVlans) for (const v of expandVlanIds(r['vlan-ids'])) used.add(v);
  for (const r of snap.vlanInterfaces) used.add(Number(r['vlan-id']));
  for (const r of [...snap.bridgePorts, ...snap.bridges]) used.add(Number(r['pvid'] || 1));
  for (let v = 4090; v >= 3000; v--) if (!used.has(v)) return v;
  return null;
}

const admitsUntagged = (row: RosRow | undefined) => (row?.['frame-types'] ?? 'admit-all') !== 'admit-only-vlan-tagged';

/** What stands between the borrowed device and a factory device on `port`. */
export function portReport(
  snap: DeviceSnapshot, path: ManagementPath, port: string, others: PortNeighbour[] = [],
): PortReport {
  const row = snap.bridgePorts.find((p) => p['interface'] === port && !yes(p['disabled']));
  const bridge = row?.['bridge'] ?? null;
  const base = { port, bridge, reason: null, blocker: null, taggedVlans: [] as number[], tempVlan: null };
  if (!row || !bridge) return { ...base, state: 'ready', access: port };
  const br = snap.bridges.find((b) => b['name'] === bridge);
  if (!yes(br?.['vlan-filtering'])) return { ...base, state: 'ready', access: bridge };

  const vids = [...new Set(snap.bridgeVlans.filter((r) => r['bridge'] === bridge).flatMap((r) => expandVlanIds(r['vlan-ids'])))];
  const taggedVlans = vids.filter((v) => vlanMembership(snap, bridge, v).tagged.includes(port)).sort((a, b) => a - b);

  const pvid = Number(row['pvid'] || 1);
  let reason: string;
  if (!admitsUntagged(row)) {
    reason = `${port} only takes tagged frames, and a new device sends untagged ones.`;
  } else {
    const m = vlanMembership(snap, bridge, pvid);
    if (!m.untagged.includes(port) || m.tagged.includes(port)) {
      reason = `${port} doesn't send VLAN ${pvid} untagged, so a new device wouldn't understand it.`;
    } else {
      const vlanIface = m.tagged.includes(bridge)
        ? snap.vlanInterfaces.find((v) => v['interface'] === bridge && Number(v['vlan-id']) === pvid && !yes(v['disabled']))
        : undefined;
      const access = vlanIface?.['name']
        ?? (Number(br?.['pvid'] || 1) === pvid && admitsUntagged(br) && m.untagged.includes(bridge) ? bridge : null);
      if (access) return { ...base, taggedVlans, state: 'ready', access };
      reason = `Untagged frames on ${port} land in VLAN ${pvid}, where this device has no interface of its own.`;
    }
  }

  const tempVlan = freeVlan(snap);
  const blocker = prepareBlocker(snap, path, port, bridge, others, tempVlan);
  return { ...base, taggedVlans, access: null, reason, blocker, tempVlan, state: blocker ? 'blocked' : 'prepare' };
}

function prepareBlocker(
  snap: DeviceSnapshot, path: ManagementPath, port: string, bridge: string, others: PortNeighbour[], tempVlan: number | null,
): string | null {
  if (path.ingressPort === port || path.ingressBond === port || path.mgmtInterface === port || path.mgmtParent === port) {
    return `MikroMan reaches this device through ${port}, so it won't change that port.`;
  }
  // Not known which port management comes in on: it could be this one.
  if (!path.mgmtInterface || (path.bridge === bridge && !path.ingressPort)) {
    return `MikroMan can't tell which port it reaches this device through, so it won't change ${port}.`;
  }
  if (others.length) {
    return `${others.map((o) => o.name).join(', ')} ${others.length === 1 ? 'is' : 'are'} connected through ${port} too. `
      + 'Plug the new device straight into a port of its own.';
  }
  if (snap.addresses.some((a) => !yes(a['disabled']) && sameSubnet(stripPrefix(a['address'] || ''), FACTORY_ADDRESS))) {
    return `This device already has an address in ${FACTORY_ADDRESS.replace(/\.1$/, '.0')}/24, the network new devices start in, `
      + 'so a second one would clash with it.';
  }
  if (tempVlan === null) return 'No VLAN ID is free for the temporary VLAN.';
  return null;
}

/** The name of the temporary VLAN interface. */
export const tempVlanName = (vid: number): string => `mtm-adopt-${vid}`;

/** What preparing the port changes, in words, for the dialog. */
export function prepareSummary(r: PortReport): string[] {
  if (r.tempVlan === null) return [];
  return [
    `VLAN ${r.tempVlan} is added, only between ${r.port} and this device, with an interface called ${tempVlanName(r.tempVlan)}.`,
    `${r.port} takes untagged frames, and puts them in VLAN ${r.tempVlan}.`,
    r.taggedVlans.length
      ? `${r.port} keeps its tagged VLANs (${r.taggedVlans.join(', ')}).`
      : `${r.port} carries no tagged VLANs.`,
  ];
}

export interface PortStep { command: string; params: Record<string, string>; describe: string }

/** Prepare the port. The port itself last, so an earlier failure leaves it as it was. */
export function prepareSteps(bridge: string, port: string, portId: string, vid: number): PortStep[] {
  return [
    { command: '/interface/vlan/add', describe: `add ${tempVlanName(vid)}`,
      params: { name: tempVlanName(vid), interface: bridge, 'vlan-id': String(vid), comment: TEMP_COMMENT } },
    { command: '/interface/bridge/vlan/add', describe: `add VLAN ${vid}`,
      params: { bridge, 'vlan-ids': String(vid), tagged: bridge, untagged: port, comment: TEMP_COMMENT } },
    { command: '/interface/bridge/port/set', describe: `let untagged frames in on ${port}`,
      params: { '.id': portId, pvid: String(vid), 'frame-types': 'admit-all' } },
  ];
}

/** What's still different from before, after the port was put back; empty when nothing is. */
export function portLeftovers(
  before: RosRow, vid: number, now: { ports: RosRow[]; vlans: RosRow[]; vlanInterfaces: RosRow[] },
): string[] {
  const out: string[] = [];
  const row = now.ports.find((p) => p['.id'] === before['.id']);
  if (!row) out.push(`${before['interface']} is no longer a bridge port`);
  else for (const k of ['pvid', 'frame-types'] as const) {
    if ((row[k] ?? '') !== (before[k] ?? '')) out.push(`${before['interface']} has ${k} ${row[k] ?? 'unset'}, not ${before[k] ?? 'unset'}`);
  }
  if (now.vlans.some((r) => (r['comment'] || '') === TEMP_COMMENT)) out.push(`VLAN ${vid} is still there`);
  if (now.vlanInterfaces.some((r) => r['name'] === tempVlanName(vid))) out.push(`${tempVlanName(vid)} is still there`);
  return out;
}

/** The port named in a neighbour's interface: "ether3,bridge", "bridge/ether3" or "ether3". */
export function neighbourPort(reported: string | null | undefined): string | null {
  const first = (reported ?? '').split(',')[0].trim();
  return first ? first.slice(first.lastIndexOf('/') + 1) : null;
}

/**
 * The one port a device is seen on. It can be reported on a VLAN interface
 * too, when it has an address in that VLAN, and that isn't a port; null when
 * two ports are left, or none.
 */
export function facingPort(reported: (string | null | undefined)[], bridgePorts: RosRow[]): string | null {
  const seen = [...new Set(reported.map(neighbourPort).filter((p): p is string => !!p))];
  const members = seen.filter((p) => bridgePorts.some((r) => r['interface'] === p));
  const ports = members.length ? members : seen;
  return ports.length === 1 ? ports[0] : null;
}

export interface VlanNaming {
  /** The borrowed device's own VLAN interfaces, by VLAN ID. */
  names: Record<number, string>;
  /** What its names start with before the ID ("L3_VLAN"), when most of them agree. */
  prefix: string | null;
}

/** How the borrowed device names its VLAN interfaces, to suggest the same on the new one (#702). */
export function vlanNaming(rows: RosRow[], bridge?: string | null): VlanNaming {
  const names: Record<number, string> = {};
  const prefixes = new Map<string, number>();
  const real = rows.filter((r) => r['name'] && r['comment'] !== TEMP_COMMENT && Number(r['vlan-id']) > 0);
  // The bridge's own first, so another parent's interface for the same VLAN doesn't win.
  for (const r of [...real].sort((a, b) => Number(b['interface'] === bridge) - Number(a['interface'] === bridge))) {
    const vid = Number(r['vlan-id']);
    names[vid] ??= r['name'];
    const m = new RegExp(`^(.*?)(?<!\\d)0*${vid}(?!\\d)`).exec(r['name']);
    if (m && /[A-Za-z]/.test(m[1])) prefixes.set(m[1], (prefixes.get(m[1]) ?? 0) + 1);
  }
  const best = [...prefixes].sort((a, b) => b[1] - a[1])[0];
  return { names, prefix: best && best[1] * 2 > real.length ? best[0] : null };
}
