/**
 * Site VLANs (#662): a site's VLAN IDs and names, kept in MikroMan, and put
 * on any of the site's devices' bridges, one device at a time under Change
 * Guard.
 *
 * A VLAN's name is the bridge VLAN entry's comment, which is what MikroMan
 * already reads as its name (utils/vlan aggregateBridgeVlans), so the names
 * show the same on the VLANs tab, the ports and the map.
 *
 * Deploying only adds: an entry, tagged ports, and the name. Access ports
 * chosen for a VLAN move to it (PVID and untagged membership), which takes
 * them out of the VLAN they were in, as the Ports tab does. Nothing else is
 * removed. Pure, so it is tested without a device; checked against RouterOS
 * 7.25.
 */
import { expandVlanIds } from './vlan';
import type { PlannedChange } from '../services/changeGuard/analyzeChange';

type Row = Record<string, string>;

export interface SiteVlan { id?: number; vlanId: number; name: string; description: string | null }

export interface SiteVlanLive {
  /** /interface/bridge/print */
  bridges: Row[];
  /** /interface/bridge/vlan/print */
  bridgeVlans: Row[];
  /** /interface/bridge/port/print */
  bridgePorts: Row[];
}

export interface DeployPorts { tagged: string[]; untagged: string[] }

export interface DeploySpec {
  vlanIds: number[];
  /** Null: the one bridge with VLAN filtering, else the only bridge. */
  bridge: string | null;
  /** Per VLAN; a VLAN left out gets the bridge's trunk ports tagged and no access ports. */
  ports?: Record<number, DeployPorts>;
}

export interface SiteVlanStep { command: string; params: Row; description: string }

export interface SiteVlanCell {
  vlanId: number; name: string;
  state: 'ok' | 'add' | 'update' | 'blocked';
  notes: string[];
}

export interface SiteVlanPlan {
  bridge: string | null;
  bridges: string[];
  filtering: boolean;
  /** The bridge and its ports, to choose tagged and access ports from. */
  ports: string[];
  /** Ports tagged in every VLAN on the bridge: the default for a new one. */
  trunks: string[];
  blocked: string | null;
  cells: SiteVlanCell[];
  cautions: string[];
  steps: SiteVlanStep[];
  change: PlannedChange;
}

/** The only writes a deploy makes. */
export const SITE_VLAN_WRITE_COMMANDS = new Set(['/interface/bridge/vlan/add', '/interface/bridge/vlan/set', '/interface/bridge/port/set']);

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const on = (v: string | undefined) => v === 'true' || v === 'yes';
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
/** "VLAN 10" is what MikroMan stores for an entry with no comment: no name. */
export const unnamed = (name: string | null | undefined, vlanId: number) => !name || name === `VLAN ${vlanId}`;

const NAME = (s: string) => s.length >= 1 && s.length <= 100 && [...s].every((ch) => ch.charCodeAt(0) >= 32);

export function parseSiteVlan(body: Record<string, unknown>): SiteVlan | { error: string } {
  const raw = typeof body.vlan_id === 'number' ? String(body.vlan_id) : String(body.vlan_id ?? '').trim();
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 4094) return { error: 'The VLAN ID must be a whole number from 1 to 4094' };
  const name = String(body.name ?? '').trim();
  if (!NAME(name)) return { error: 'Give the VLAN a name of up to 100 characters, on one line' };
  const d = String(body.description ?? '').trim();
  if (d.length > 255 || [...d].some((ch) => ch.charCodeAt(0) < 32)) return { error: 'The description must be one line, at most 255 characters' };
  return { vlanId: Number(raw), name, description: d || null };
}

/** A deploy as the form sends it, checked against the site's list. */
export function parseDeploySpec(body: Record<string, unknown>, siteVlanIds: number[]): DeploySpec | { error: string } {
  const ids = Array.isArray(body.vlan_ids) ? [...new Set(body.vlan_ids.map(Number))] : [];
  if (!ids.length) return { error: 'Choose at least one VLAN' };
  const stray = ids.find((v) => !siteVlanIds.includes(v));
  if (stray !== undefined) return { error: `VLAN ${stray} is not in this site's list` };
  const bridge = typeof body.bridge === 'string' && body.bridge.trim() ? body.bridge.trim() : null;
  const port = (s: unknown) => typeof s === 'string' && s.length >= 1 && s.length <= 64 && !/[,"\\]/.test(s);
  let ports: Record<number, DeployPorts> | undefined;
  if (body.ports && typeof body.ports === 'object') {
    ports = {};
    for (const [k, v] of Object.entries(body.ports as Record<string, unknown>)) {
      const id = Number(k);
      if (!ids.includes(id)) continue;
      const p = (v ?? {}) as { tagged?: unknown; untagged?: unknown };
      const tagged = Array.isArray(p.tagged) ? [...new Set(p.tagged)] : [];
      const untagged = Array.isArray(p.untagged) ? [...new Set(p.untagged)] : [];
      if (![...tagged, ...untagged].every(port)) return { error: `VLAN ${id}: a port name isn't valid` };
      const both = (tagged as string[]).find((t) => (untagged as string[]).includes(t));
      if (both) return { error: `VLAN ${id}: ${both} can't be both tagged and an access port` };
      ports[id] = { tagged: tagged as string[], untagged: untagged as string[] };
    }
    // One access VLAN per port.
    const seen = new Map<string, number>();
    for (const [id, p] of Object.entries(ports)) {
      for (const u of p.untagged) {
        if (seen.has(u)) return { error: `${u} can be an access port in one VLAN only (VLAN ${seen.get(u)} and ${id})` };
        seen.set(u, Number(id));
      }
    }
  }
  return { vlanIds: ids, bridge, ports };
}

/** Which bridge a deploy goes on, or why it can't choose. */
export function chooseBridge(live: SiteVlanLive, wanted: string | null): { bridge: string } | { error: string } {
  const names = live.bridges.map((b) => b['name']).filter(Boolean);
  if (wanted) return names.includes(wanted) ? { bridge: wanted } : { error: `There's no bridge ${wanted} on this device` };
  if (!names.length) return { error: 'This device has no bridge' };
  const filtering = live.bridges.filter((b) => on(b['vlan-filtering'])).map((b) => b['name']);
  if (filtering.length === 1) return { bridge: filtering[0] };
  if (names.length === 1) return { bridge: names[0] };
  return { error: 'This device has several bridges: choose one' };
}

export function planSiteVlans(defs: SiteVlan[], live: SiteVlanLive, spec: DeploySpec): SiteVlanPlan {
  const bridges = live.bridges.map((b) => b['name']).filter(Boolean);
  const empty: SiteVlanPlan = {
    bridge: null, bridges, filtering: false, ports: [], trunks: [], blocked: null, cells: [], cautions: [], steps: [],
    change: { kind: 'batch', changes: [] },
  };
  const chosen = chooseBridge(live, spec.bridge);
  if ('error' in chosen) return { ...empty, blocked: chosen.error };
  const bridge = chosen.bridge;
  const filtering = on(live.bridges.find((b) => b['name'] === bridge)?.['vlan-filtering']);
  const portRows = live.bridgePorts.filter((p) => p['bridge'] === bridge && !on(p['dynamic']));
  const ports = [bridge, ...portRows.map((p) => p['interface']).filter(Boolean)];
  // Static rows only: dynamic ones are RouterOS's own (PVIDs, MVRP) and can't be edited.
  const rows = live.bridgeVlans.filter((r) => r['bridge'] === bridge && !on(r['dynamic']) && r['.id']);
  // Working copies: several VLANs may touch one row (an access port moving).
  const work = new Map(rows.map((r) => [r['.id'], { tagged: list(r['tagged']), untagged: list(r['untagged']), comment: r['comment'] ?? '' }]));
  const tagSets = rows.map((r) => list(r['tagged'])).filter((t) => t.length);
  const trunks = tagSets.length ? tagSets.reduce((a, b) => a.filter((x) => b.includes(x))) : [];

  const cells: SiteVlanCell[] = [];
  const cautions: string[] = [];
  const adds: SiteVlanStep[] = [];
  const pvidSteps: SiteVlanStep[] = [];
  const touched = new Set<string>();
  const changes: PlannedChange[] = [];
  const rowsFor = (v: number) => rows.filter((r) => expandVlanIds(r['vlan-ids']).includes(v));

  for (const v of spec.vlanIds) {
    const def = defs.find((d) => d.vlanId === v);
    if (!def) continue;
    const want = spec.ports?.[v] ?? { tagged: trunks, untagged: [] };
    const notes: string[] = [];
    const strangers = [...want.tagged, ...want.untagged].filter((p) => !ports.includes(p));
    if (strangers.length) {
      cells.push({ vlanId: v, name: def.name, state: 'blocked', notes: [`Not in ${bridge}: ${strangers.join(', ')}`] });
      continue;
    }
    if (want.untagged.includes(bridge)) {
      cells.push({ vlanId: v, name: def.name, state: 'blocked', notes: [`${bridge} itself can only be tagged`] });
      continue;
    }
    const found = rowsFor(v);
    const own = found.find((r) => expandVlanIds(r['vlan-ids']).length === 1);
    const shared = found.filter((r) => r !== own);

    // Access ports: the PVID, and out of any other VLAN's untagged list.
    for (const u of want.untagged) {
      const bp = portRows.find((p) => p['interface'] === u)!;
      if ((bp['pvid'] ?? '1') !== String(v)) {
        pvidSteps.push({ command: '/interface/bridge/port/set', params: { '.id': bp['.id'], pvid: String(v) }, description: `Make ${u} an access port in VLAN ${v} (PVID ${bp['pvid'] ?? '1'} → ${v})` });
        changes.push({ kind: 'port.vlan', port: u, pvid: v, tagged: [], untagged: [v] });
        notes.push(`${u}: access port, PVID ${bp['pvid'] ?? '1'} → ${v}`);
      }
      for (const r of rows) {
        const w = work.get(r['.id'])!;
        if (r !== own && w.untagged.includes(u)) {
          if (expandVlanIds(r['vlan-ids']).length > 1) {
            cautions.push(`${u} is untagged in the entry for VLANs ${r['vlan-ids']}, which is shared, so it stays there too; edit it on the VLANs tab.`);
            continue;
          }
          w.untagged = w.untagged.filter((x) => x !== u);
          touched.add(r['.id']);
        }
      }
    }

    if (!own) {
      if (shared.length) {
        // Present, but on an entry with other VLANs: changing it would change them too.
        const missing = want.tagged.filter((t) => !shared.some((r) => list(r['tagged']).includes(t)));
        if (missing.length || want.untagged.length) {
          cells.push({ vlanId: v, name: def.name, state: 'blocked', notes: [`Shares an entry with VLANs ${shared[0]['vlan-ids']}: change its ports on the VLANs tab`] });
        } else {
          cells.push({ vlanId: v, name: def.name, state: 'ok', notes: [`Shares an entry with VLANs ${shared[0]['vlan-ids']}, so its name stays as it is`] });
        }
        continue;
      }
      const params: Row = { bridge, 'vlan-ids': String(v), comment: def.name };
      if (want.tagged.length) params['tagged'] = want.tagged.join(',');
      if (want.untagged.length) params['untagged'] = want.untagged.join(',');
      adds.push({ command: '/interface/bridge/vlan/add', params, description: `Add VLAN ${v} (${def.name}) to ${bridge}${want.tagged.length ? `, tagged on ${want.tagged.join(', ')}` : ''}${want.untagged.length ? `, access on ${want.untagged.join(', ')}` : ''}` });
      changes.push({ kind: 'vlan.add', bridge, vlanId: v, tagged: want.tagged, untagged: want.untagged });
      cells.push({ vlanId: v, name: def.name, state: 'add', notes });
      continue;
    }

    const w = work.get(own['.id'])!;
    const conflict = want.tagged.filter((t) => w.untagged.includes(t));
    if (conflict.length) {
      cells.push({ vlanId: v, name: def.name, state: 'blocked', notes: [`${conflict.join(', ')} ${conflict.length === 1 ? 'is an access port' : 'are access ports'} in VLAN ${v} here, so can't be tagged in it too`] });
      continue;
    }
    const addTagged = want.tagged.filter((t) => !w.tagged.includes(t));
    const addUntagged = want.untagged.filter((u) => !w.untagged.includes(u));
    if (addTagged.length) { w.tagged = [...w.tagged, ...addTagged]; notes.push(`tagged + ${addTagged.join(', ')}`); }
    if (addUntagged.length) { w.untagged = [...w.untagged, ...addUntagged]; notes.push(`access + ${addUntagged.join(', ')}`); }
    if (w.comment !== def.name) { notes.push(`name ${w.comment || '(none)'} → ${def.name}`); w.comment = def.name; }
    if (addTagged.length || addUntagged.length || notes.some((n) => n.startsWith('name '))) touched.add(own['.id']);
    cells.push({ vlanId: v, name: def.name, state: notes.length ? 'update' : 'ok', notes });
  }

  // Each changed row as it ends up: first what leaves a row (so a moving access
  // port is never untagged in two entries at once), then what joins one.
  const removals: SiteVlanStep[] = [];
  const sets: SiteVlanStep[] = [];
  for (const r of rows) {
    if (!touched.has(r['.id'])) continue;
    const w = work.get(r['.id'])!;
    const ids = r['vlan-ids'];
    const before = { tagged: list(r['tagged']), untagged: list(r['untagged']) };
    const kept = { tagged: before.tagged.filter((x) => w.tagged.includes(x)), untagged: before.untagged.filter((x) => w.untagged.includes(x)) };
    const shrinks = kept.tagged.length < before.tagged.length || kept.untagged.length < before.untagged.length;
    const grows = kept.tagged.length < w.tagged.length || kept.untagged.length < w.untagged.length;
    if (shrinks) {
      const params: Row = { '.id': r['.id'] };
      if (kept.tagged.length < before.tagged.length) params['tagged'] = kept.tagged.join(',');
      if (kept.untagged.length < before.untagged.length) params['untagged'] = kept.untagged.join(',');
      const gone = [...before.tagged, ...before.untagged].filter((x) => !kept.tagged.includes(x) && !kept.untagged.includes(x));
      removals.push({ command: '/interface/bridge/vlan/set', params, description: `Take ${gone.join(', ')} out of VLAN ${ids} on ${bridge}` });
    }
    const params: Row = { '.id': r['.id'] };
    if (grows && !sameSet(w.tagged, kept.tagged)) params['tagged'] = w.tagged.join(',');
    if (grows && !sameSet(w.untagged, kept.untagged)) params['untagged'] = w.untagged.join(',');
    if (w.comment !== (r['comment'] ?? '')) params['comment'] = w.comment;
    if (Object.keys(params).length > 1) {
      sets.push({ command: '/interface/bridge/vlan/set', params, description: `Update VLAN ${ids} on ${bridge}: ${[
        params['comment'] !== undefined && `name ${params['comment']}`,
        params['tagged'] !== undefined && `tagged ${w.tagged.join(', ') || '(none)'}`,
        params['untagged'] !== undefined && `untagged ${w.untagged.join(', ') || '(none)'}`,
      ].filter(Boolean).join('; ')}` });
    }
    const single = expandVlanIds(ids);
    if (single.length === 1) changes.push({ kind: 'vlan.update', bridge, vlanId: single[0], tagged: w.tagged, untagged: w.untagged });
  }

  if (!filtering && (adds.length || sets.length || removals.length || pvidSteps.length)) {
    cautions.push(`VLAN filtering is off on ${bridge}: the VLANs are added, but do nothing until it's turned on (Bridges tab).`);
  }
  // Entries before PVIDs, so an access port's new VLAN exists before its PVID points there.
  const steps = [...removals, ...adds, ...sets, ...pvidSteps];
  return { bridge, bridges, filtering, ports, trunks, blocked: null, cells, cautions, steps, change: { kind: 'batch', changes } };
}

/** RouterOS's default PVID: on every bridge, so never a suggestion or an extra. */
export const DEFAULT_VLAN = 1;

export interface CoverageRow { device_id: number; vlan_id: number; name: string | null }

/** How each device stands against the site's list, from what MikroMan last read. */
export function siteVlanCoverage(defs: SiteVlan[], rows: CoverageRow[], deviceIds: number[]) {
  return deviceIds.map((id) => {
    const mine = rows.filter((r) => r.device_id === id);
    const vlans = defs.map((d) => {
      const hits = mine.filter((r) => r.vlan_id === d.vlanId);
      const named = hits.map((r) => r.name).filter((n): n is string => !unnamed(n, d.vlanId));
      const state = !hits.length ? 'missing' : named.includes(d.name) ? 'ok' : named.length ? 'renamed' : 'unnamed';
      return { vlan_id: d.vlanId, state, device_name: named.find((n) => n !== d.name) ?? null };
    });
    // VLAN 1 is every bridge's default: only worth a mention once it's in the list.
    const extra = [...new Map(mine.filter((r) => r.vlan_id !== DEFAULT_VLAN && !defs.some((d) => d.vlanId === r.vlan_id))
      .map((r) => [r.vlan_id, { vlan_id: r.vlan_id, name: unnamed(r.name, r.vlan_id) ? null : r.name }])).values()]
      .sort((a, b) => a.vlan_id - b.vlan_id);
    return { device_id: id, vlans, extra };
  });
}
