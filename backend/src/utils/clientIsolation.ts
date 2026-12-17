/**
 * Client isolation by port tag (#590), without I/O.
 *
 * A bridge horizon: ports of one bridge with the same horizon number don't
 * forward to each other, only to ports without it (the uplink, the router).
 * So every port tagged "Clients" gets the tag's horizon, and clients on them
 * reach the gateway but not each other. It's per bridge, per device: clients
 * on two different switches still meet through the uplinks, unless the
 * downlinks towards the access switches carry the tag too.
 */

export const MAX_HORIZON = 4294967295;

/** A horizon as given: a whole number 1 to 4294967295, or null/'none'/'' for none. */
export function parseHorizon(raw: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '' || raw === 'none') return { ok: true, value: null };
  const s = String(raw).trim();
  if (!/^\d{1,10}$/.test(s)) return { ok: false, error: 'A horizon is a whole number from 1 to 4294967295.' };
  const n = Number(s);
  if (n < 1 || n > MAX_HORIZON) return { ok: false, error: 'A horizon is a whole number from 1 to 4294967295.' };
  return { ok: true, value: n };
}

export interface IsolationPort {
  name: string;
  /** The bridge it's a port of; null when it isn't a bridge port (nothing to set). */
  bridge: string | null;
  /** The horizon now, null for none. */
  horizon: string | null;
  /** Hardware offloaded now. */
  hw: boolean;
  /** What it should be: the tag's horizon (as text), or none. */
  wanted: string | null;
  /** Needs a change. */
  change: boolean;
  /** Why it's left as it is, when it's left out on purpose (the device's way up). */
  skip?: string;
}

/**
 * Each tagged port against the bridge port list: where it is and what changes.
 * On: every tagged bridge port gets `horizon`. Off: ports still carrying
 * `horizon` go back to none; a horizon set some other way is left alone.
 */
export function isolationPlan(
  tagged: string[], bridgePorts: Record<string, string>[], horizon: number | null, on: boolean,
  skips: ReadonlyMap<string, string> = new Map(),
): IsolationPort[] {
  const h = horizon === null ? null : String(horizon);
  return [...tagged].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((name) => {
    const p = bridgePorts.find((r) => r['interface'] === name && r['dynamic'] !== 'true');
    if (!p) return { name, bridge: null, horizon: null, hw: false, wanted: on ? h : null, change: false };
    const now = p['horizon'] && p['horizon'] !== 'none' ? p['horizon'] : null;
    const hw = p['hw'] === 'true' || p['hw'] === 'yes';
    const skip = skips.get(name);
    if (skip) return { name, bridge: p['bridge'] ?? null, horizon: now, hw, wanted: now, change: false, skip };
    const wanted = on ? h : (h !== null && now === h ? null : now);
    return { name, bridge: p['bridge'] ?? null, horizon: now, hw, wanted, change: now !== wanted };
  });
}

const names = (list: string | undefined) => (list ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

/**
 * Client isolation by VLAN (#590): a device's access ports whose untagged
 * VLAN (PVID) is `vlan`, from one read of its bridges. Only bridges with VLAN
 * filtering on, where a PVID means something. Trunks are left out: a port
 * that admits tagged frames only, or that some bridge VLAN entry carries
 * tagged, even one with `vlan` as its native VLAN. Dynamic ports (added by
 * CAPsMAN and the like) too.
 */
export function vlanAccessPorts(
  bridges: Record<string, string>[], bridgePorts: Record<string, string>[], bridgeVlans: Record<string, string>[], vlan: number,
): string[] {
  const filtering = new Set(bridges.filter((b) => yes(b['vlan-filtering'])).map((b) => b['name']));
  return bridgePorts.filter((p) => {
    if (p['dynamic'] === 'true' || !filtering.has(p['bridge']) || !p['interface']) return false;
    if (Number(p['pvid'] || '1') !== vlan) return false;
    if (p['frame-types'] === 'admit-only-vlan-tagged') return false;
    return !bridgeVlans.some((v) => v['bridge'] === p['bridge'] && names(v['tagged']).includes(p['interface']));
  }).map((p) => p['interface']);
}
