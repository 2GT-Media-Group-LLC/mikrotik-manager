/**
 * Site Wi-Fi: the site's SSIDs, written by MTM onto every access point's own
 * radios as ordinary local SSIDs, instead of a CAPsMAN controller handing them
 * out (Rich, 2026-12-04).
 *
 * A controller-supplied VLAN (datapath.vlan-id from CAPsMAN) doesn't work on
 * an AP whose bridge has VLAN filtering on (tested on a wAP ax: the client's
 * traffic entered untagged on the port's PVID), and each wifi package wants
 * its VLANs differently. MTM talks to every AP anyway, so it writes each one
 * in its own dialect:
 *
 *   bridge with VLAN filtering on   the SSID's bridge port gets the VLAN as its
 *                                   PVID and is an untagged member of it; a new
 *                                   VLAN row is tagged on the bridge's trunk
 *                                   ports (those already tagged in other rows).
 *   filtering off, wifi package     the SSID tags its own traffic (datapath.vlan-id).
 *   filtering off, legacy wireless  vlan-mode=use-tag, vlan-id.
 *   filtering off, wifi-qcom-ac     can't tag on the SSID: refused, with why.
 *
 * MTM never turns VLAN filtering on by itself. The SSIDs it makes carry the
 * comment `mtm-site-wifi:<id>`, so it knows them again; an SSID already on a
 * radio with the same name is taken over (the plan says so first). Every AP is
 * written on its own, under Change Guard.
 */
import type { PlannedChange } from '../services/changeGuard/analyzeChange';
import { capsmanPassphraseError, capsmanSsidError } from './capsmanSetup';
import { expandVlanIds } from './vlan';
import { legacyProfileParams } from '../services/mikrotik/legacySecurity';

type Row = Record<string, string>;

export type SiteWifiBand = 'both' | '2ghz' | '5ghz';
export type SiteWifiSecurity = 'wpa2' | 'wpa2-wpa3';

export interface SiteWifiNetwork {
  id: number;
  ssid: string;
  passphrase: string;
  band: SiteWifiBand;
  vlanId: number | null;
  security: SiteWifiSecurity;
}

/** What one AP has, read in one go (DeviceCollector.readSiteWifi). */
export interface SiteWifiLive {
  pkg: 'wifi' | 'wireless';
  /** The wifi-qcom-ac package: an SSID can't tag a VLAN of its own. */
  qcomAc: boolean;
  /** /interface/wifi/print or /interface/wireless/print. */
  interfaces: Row[];
  /** /interface/wifi/radio/print (wifi only). */
  radios: Row[];
  /** Radios a CAPsMAN controller provisions. */
  capsmanOwned: string[];
  bridges: Row[];
  bridgePorts: Row[];
  bridgeVlans: Row[];
  /** /interface/wireless/security-profiles/print (legacy only). */
  securityProfiles: Row[];
}

export interface SiteWifiStep { command: string; params: Row; description: string }

export type CellState = 'ok' | 'add' | 'update' | 'adopt' | 'blocked';

/** One network on one radio of the AP. */
export interface SiteWifiCell {
  networkId: number;
  radio: string;
  band: '2ghz' | '5ghz';
  state: CellState;
  /** The SSID's interface, there now or to be made. */
  iface: string | null;
  /** What differs (update, adopt), or why it can't be done (blocked). */
  notes: string[];
}

export interface SiteWifiPlan {
  bridge: string | null;
  filtering: boolean;
  /** Why nothing can be done on this AP at all. */
  blocked: string | null;
  cells: SiteWifiCell[];
  /** MTM's SSIDs no longer wanted, removed. */
  removals: { iface: string; ssid: string; radio: string }[];
  steps: SiteWifiStep[];
  /** What to read before applying: bridge VLAN changes, SSIDs taken over. */
  cautions: string[];
  /** For Change Guard's prediction. */
  change: PlannedChange;
}

export const SITE_WIFI_TAG_PREFIX = 'mtm-site-wifi:';
/**
 * The comment on an SSID MTM made: `mtm-site-wifi:<install>:<network>`. The
 * install (8 hex, one per MikroTik Manager) is there because two managers can
 * share an AP, and network numbers are each one's own: without it, one's
 * Apply took the other's SSIDs for its own deleted networks and removed them.
 */
export const siteWifiTag = (install: string, id: number): string => `${SITE_WIFI_TAG_PREFIX}${install}:${id}`;
export interface SiteWifiTag {
  /** null: written before 1.2.0-beta.21, which didn't say which install. */
  install: string | null;
  id: number;
}
/** What a comment marks, or null. */
export function parseSiteWifiTag(comment: string | undefined): SiteWifiTag | null {
  const c = comment ?? '';
  if (!c.startsWith(SITE_WIFI_TAG_PREFIX)) return null;
  const parts = c.slice(SITE_WIFI_TAG_PREFIX.length).split(':');
  const id = parts[parts.length - 1];
  if (!/^\d{1,9}$/.test(id)) return null;
  if (parts.length === 1) return { install: null, id: Number(id) };
  return parts.length === 2 && /^[0-9a-f]{8}$/.test(parts[0]) ? { install: parts[0], id: Number(id) } : null;
}
/** The legacy security profile shared by one network's SSIDs on an AP. */
export const siteWifiProfile = (install: string, id: number): string => `mtm-site-wifi-${install}-${id}`;

/** Only these writes; DeviceCollector.writeSiteWifi refuses anything else. */
export const SITE_WIFI_WRITE_COMMANDS = new Set([
  '/interface/wifi/add', '/interface/wifi/set', '/interface/wifi/remove',
  '/interface/wireless/add', '/interface/wireless/set', '/interface/wireless/remove',
  '/interface/wireless/security-profiles/add', '/interface/wireless/security-profiles/set',
  '/interface/wireless/security-profiles/remove',
  '/interface/bridge/port/add', '/interface/bridge/port/set', '/interface/bridge/port/remove',
  '/interface/bridge/vlan/add', '/interface/bridge/vlan/set',
]);

const BANDS: SiteWifiBand[] = ['both', '2ghz', '5ghz'];
const SECURITIES: SiteWifiSecurity[] = ['wpa2', 'wpa2-wpa3'];

/**
 * The form, checked. `stored`: the network being edited, whose password an
 * empty one keeps.
 */
export function parseSiteWifiNetwork(body: unknown, stored?: { passphrase: string }):
  { network: Omit<SiteWifiNetwork, 'id'> } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const ssid = typeof b.ssid === 'string' ? b.ssid : '';
  const ssidError = capsmanSsidError(ssid);
  if (ssidError) return { error: ssidError };
  if (ssid !== ssid.trim()) return { error: 'The SSID can\'t start or end with a space.' };
  const given = typeof b.passphrase === 'string' ? b.passphrase : '';
  const passError = capsmanPassphraseError(given, !!stored);
  if (passError) return { error: passError };
  const band = (b.band ?? 'both') as SiteWifiBand;
  if (!BANDS.includes(band)) return { error: 'The band is both, 2.4 GHz or 5 GHz.' };
  const security = (b.security ?? 'wpa2-wpa3') as SiteWifiSecurity;
  if (!SECURITIES.includes(security)) return { error: 'Security is WPA2 or WPA2/WPA3.' };
  let vlanId: number | null = null;
  if (b.vlan_id !== undefined && b.vlan_id !== null && b.vlan_id !== '') {
    const v = Number(b.vlan_id);
    if (!Number.isInteger(v) || v < 1 || v > 4094) return { error: 'The VLAN ID is a whole number from 1 to 4094, or empty for none.' };
    vlanId = v;
  }
  return { network: { ssid, passphrase: given || stored!.passphrase, band, vlanId, security } };
}

// ─── Reading the AP ──────────────────────────────────────────────────────────

interface Radio {
  name: string;
  band: '2ghz' | '5ghz' | '6ghz' | null;
  maxInterfaces: number | null;
  capsman: boolean;
  station: boolean;
  disabled: boolean;
}

function bandOf(text: string | undefined): Radio['band'] {
  const t = (text ?? '').trim();
  return t.startsWith('2ghz') ? '2ghz' : t.startsWith('5ghz') ? '5ghz' : t.startsWith('6ghz') ? '6ghz' : null;
}

function radiosOf(live: SiteWifiLive): Radio[] {
  return live.interfaces.filter((r) => r['name'] && !r['master-interface']).map((m) => {
    const radio = live.radios.find((r) => r['interface'] === m['name']);
    const band = bandOf(radio?.['bands']) ?? bandOf(m['channel.band']) ?? bandOf(m['band']);
    const mode = live.pkg === 'wifi' ? m['configuration.mode'] : m['mode'];
    const max = Number(radio?.['max-interfaces']);
    return {
      name: m['name'], band,
      maxInterfaces: Number.isFinite(max) && max > 0 ? max : null,
      capsman: live.capsmanOwned.includes(m['name']),
      station: /^station/.test(mode ?? ''),
      disabled: m['disabled'] === 'true',
    };
  });
}

const ssidOf = (live: SiteWifiLive, r: Row): string => (live.pkg === 'wifi' ? r['configuration.ssid'] : r['ssid']) ?? '';
const listOf = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const bandLabel = (b: string) => (b === '2ghz' ? '2.4 GHz' : b === '5ghz' ? '5 GHz' : b);

/** The bridge the AP's Wi-Fi belongs in: where its radios are, or its only bridge. */
function chooseBridge(live: SiteWifiLive, radios: Radio[]): string | null {
  for (const r of radios) {
    const port = live.bridgePorts.find((p) => p['interface'] === r.name);
    if (port?.['bridge']) return port['bridge'];
  }
  return live.bridges.length === 1 ? live.bridges[0]['name'] ?? null : null;
}

// ─── Planning ────────────────────────────────────────────────────────────────

interface VlanRow { id: string | null; vlanIds: string; tagged: string[]; untagged: string[]; was: string }
const rowKey = (r: VlanRow) => JSON.stringify([r.tagged, r.untagged]);

export function planSiteWifi(networks: SiteWifiNetwork[], live: SiteWifiLive, install: string): SiteWifiPlan {
  const radios = radiosOf(live);
  const bridge = chooseBridge(live, radios);
  const bridgeRow = live.bridges.find((b) => b['name'] === bridge);
  const filtering = bridgeRow?.['vlan-filtering'] === 'true';
  const empty: SiteWifiPlan = { bridge, filtering, blocked: null, cells: [], removals: [], steps: [], cautions: [], change: { kind: 'batch', changes: [] } };
  if (radios.length === 0) return { ...empty, blocked: 'No radios of its own.' };
  if (!bridge) {
    return { ...empty, blocked: live.bridges.length === 0
      ? 'It has no bridge to put the SSIDs in.'
      : 'MTM can\'t tell which bridge its Wi-Fi belongs in: put a radio in a bridge first.' };
  }

  const wifi = live.pkg === 'wifi';
  const menu = wifi ? '/interface/wifi' : '/interface/wireless';
  const cells: SiteWifiCell[] = [];
  const cautions: string[] = [];
  const changes: PlannedChange[] = [];
  const profileSteps: SiteWifiStep[] = [];
  const removeSteps: SiteWifiStep[] = [];
  const ifaceSteps: SiteWifiStep[] = [];
  const portSteps: SiteWifiStep[] = [];
  const lateSteps: SiteWifiStep[] = [];

  // The bridge's static VLAN rows, edited as a working copy and written last.
  const rows: VlanRow[] = live.bridgeVlans
    .filter((r) => r['bridge'] === bridge && r['dynamic'] !== 'true')
    .map((r) => ({ id: r['.id'] ?? null, vlanIds: r['vlan-ids'] ?? '', tagged: listOf(r['tagged']), untagged: listOf(r['untagged']), was: '' }));
  for (const r of rows) r.was = rowKey(r);
  const wifiNames = new Set(live.interfaces.map((r) => r['name']));
  // Trunk ports: tagged in some VLAN already, other than the bridge itself and the radios.
  const trunks = [...new Set(rows.flatMap((r) => r.tagged))].filter((p) => p !== bridge && !wifiNames.has(p));

  // Names for new SSIDs.
  const taken = new Set([...live.interfaces.map((r) => r['name']), ...live.bridges.map((b) => b['name'])]);
  const prefix = wifi ? 'wifi' : 'wlan';
  const nextName = () => { let i = 1; while (taken.has(`${prefix}${i}`)) i++; const n = `${prefix}${i}`; taken.add(n); return n; };

  const portOf = (iface: string) => live.bridgePorts.find((p) => p['interface'] === iface);
  const authFor = (n: SiteWifiNetwork) => (wifi && n.security === 'wpa2-wpa3' ? ['wpa2-psk', 'wpa3-psk'] : ['wpa2-psk']);
  const counts = new Map(radios.map((r) => [r.name, live.interfaces.filter((i) => i['name'] === r.name || i['master-interface'] === r.name).length]));

  // Whose an SSID is. This install's tag, or an old tag (no install) with one
  // of this site's network numbers, is ours. Another install's tag, or an old
  // tag with a number this site doesn't have, belongs to another MikroTik
  // Manager (or to a network deleted before the tag said whose it was): never
  // changed, taken over or removed here.
  const ids = new Set(networks.map((n) => n.id));
  const tagOf = (i: Row) => parseSiteWifiTag(i['comment']);
  const ownedId = (i: Row): number | null => {
    const t = tagOf(i);
    if (!t) return null;
    if (t.install === install || (t.install === null && ids.has(t.id))) return t.id;
    return null;
  };
  const foreign = (i: Row): boolean => { const t = tagOf(i); return !!t && ownedId(i) === null; };

  // Legacy: one security profile per network, made or brought in line once.
  const profileReady = new Set<number>();
  const ensureProfile = (n: SiteWifiNetwork) => {
    if (wifi || profileReady.has(n.id)) return;
    profileReady.add(n.id);
    const name = siteWifiProfile(install, n.id);
    const want = legacyProfileParams(n.passphrase, 'wpa2-psk');
    const have = live.securityProfiles.find((p) => p['name'] === name);
    if (!have) {
      profileSteps.push({ command: '/interface/wireless/security-profiles/add', params: { name, ...want }, description: `Add security profile ${name} (WPA2) for ${n.ssid}` });
    } else if (Object.entries(want).some(([k, v]) => (have[k] ?? '') !== v)) {
      profileSteps.push({ command: '/interface/wireless/security-profiles/set', params: { '.id': have['.id'], ...want }, description: `Update security profile ${name} for ${n.ssid}` });
    }
  };

  /** Make `iface` an untagged member of VLAN `vlan` in the working rows; a problem as text. */
  const joinVlan = (iface: string, vlan: number): string | null => {
    for (const r of rows) {
      if (r.vlanIds !== String(vlan) && r.untagged.includes(iface)) r.untagged = r.untagged.filter((p) => p !== iface);
    }
    let row = rows.find((r) => r.vlanIds === String(vlan));
    if (!row) {
      const shared = rows.find((r) => expandVlanIds(r.vlanIds).includes(vlan));
      if (shared) return `VLAN ${vlan} shares a row with other VLANs on ${bridge} (${shared.vlanIds}). Split it under VLANs first.`;
      if (trunks.length === 0) return `No port of ${bridge} is tagged in any VLAN yet, so MTM can't tell which is the uplink. Tag VLAN ${vlan} on it first.`;
      row = { id: null, vlanIds: String(vlan), tagged: [...trunks], untagged: [], was: '' };
      rows.push(row);
    }
    row.tagged = row.tagged.filter((p) => p !== iface);
    if (!row.untagged.includes(iface)) row.untagged.push(iface);
    return null;
  };

  /** The VLAN a network needs on this AP's bridge, or why it can't have it. */
  const vlanProblem = (n: SiteWifiNetwork): string | null => {
    if (!n.vlanId || filtering) return null;
    if (live.qcomAc) return `The wifi-qcom-ac package can't tag a VLAN on an SSID, and VLAN filtering is off on ${bridge}. Turn it on (Bridges tab) first; MTM doesn't turn it on by itself.`;
    return null;
  };

  const kept = new Set<string>();
  /** Legacy SSIDs this plan moves to another security profile. */
  const profileMoves = new Map<string, string>();
  for (const n of networks) {
    const want = radios.filter((r) => (r.band === '2ghz' || r.band === '5ghz') && (n.band === 'both' || n.band === r.band));
    for (const radio of want) {
      const band = radio.band as '2ghz' | '5ghz';
      const on = live.interfaces.filter((i) => i['name'] === radio.name || i['master-interface'] === radio.name);
      const mine = on.find((i) => ownedId(i) === n.id);
      const found = mine ?? on.find((i) => !tagOf(i) && ssidOf(live, i) === n.ssid);
      // The same SSID run by another MikroTik Manager: not taken over, and not doubled.
      const theirs = found ? undefined : on.find((i) => foreign(i) && ssidOf(live, i) === n.ssid);
      const cell: SiteWifiCell = { networkId: n.id, radio: radio.name, band, state: 'ok', iface: (found ?? theirs)?.['name'] ?? null, notes: [] };
      cells.push(cell);
      if (found) kept.add(found['name']);
      const blocked = (why: string) => { cell.state = 'blocked'; cell.notes = [why]; };
      if (theirs) {
        blocked(`${theirs['name']} already broadcasts ${n.ssid} for another MikroTik Manager (its comment is ${theirs['comment']}). Remove it there, or clear that comment to let this one take it over.`);
        continue;
      }
      if (radio.capsman) { blocked(`${radio.name} is provisioned by CAPsMAN.`); continue; }
      if (radio.station) { blocked(`${radio.name} is a station (an uplink), not an access point.`); continue; }
      const vp = vlanProblem(n);
      if (vp) { blocked(vp); continue; }
      if (!wifi && n.security === 'wpa2-wpa3') cell.notes.push('Legacy wireless has no WPA3: WPA2 only.');
      if (radio.disabled) cell.notes.push(`${radio.name} is disabled, so the SSID won't be on the air until it's on.`);

      if (!found) {
        if (radio.maxInterfaces && (counts.get(radio.name) ?? 0) >= radio.maxInterfaces) {
          blocked(`${radio.name} already has ${radio.maxInterfaces} SSIDs, its most.`); continue;
        }
        const name = nextName();
        if (n.vlanId && filtering) {
          const problem = joinVlan(name, n.vlanId);
          if (problem) { taken.delete(name); blocked(problem); continue; }
        }
        counts.set(radio.name, (counts.get(radio.name) ?? 0) + 1);
        cell.state = 'add';
        cell.iface = name;
        ensureProfile(n);
        const tagOwn = !!n.vlanId && !filtering;
        const params: Row = wifi
          ? {
            name, 'master-interface': radio.name, 'configuration.ssid': n.ssid,
            'security.authentication-types': authFor(n).join(','), 'security.passphrase': n.passphrase,
            ...(tagOwn ? { 'datapath.vlan-id': String(n.vlanId) } : {}),
            comment: siteWifiTag(install, n.id), disabled: 'no',
          }
          : {
            name, 'master-interface': radio.name, ssid: n.ssid, mode: 'ap-bridge', 'security-profile': siteWifiProfile(install, n.id),
            ...(tagOwn ? { 'vlan-mode': 'use-tag', 'vlan-id': String(n.vlanId) } : {}),
            comment: siteWifiTag(install, n.id), disabled: 'no',
          };
        ifaceSteps.push({ command: `${menu}/add`, params, description: `Add SSID ${n.ssid} on ${radio.name} (${bandLabel(band)}) as ${name}${tagOwn ? `, tagging VLAN ${n.vlanId}` : ''}` });
        const pvid: Row = n.vlanId && filtering ? { pvid: String(n.vlanId) } : {};
        portSteps.push({ command: '/interface/bridge/port/add', params: { bridge, interface: name, ...pvid }, description: `Put ${name} in ${bridge}${n.vlanId && filtering ? `, VLAN ${n.vlanId} untagged (PVID)` : ''}` });
        if (n.vlanId && filtering) changes.push({ kind: 'port.vlan', port: name, pvid: n.vlanId, tagged: [], untagged: [n.vlanId] });
        continue;
      }

      // There already: bring it in line.
      const iface = found['name'];
      const diffs: string[] = [];
      const set: Row = {};
      if (ssidOf(live, found) !== n.ssid) { diffs.push(`SSID ${ssidOf(live, found) || '(none)'} → ${n.ssid}`); set[wifi ? 'configuration.ssid' : 'ssid'] = n.ssid; }
      if (wifi) {
        if ((found['security.passphrase'] ?? '') !== n.passphrase) { diffs.push('password'); set['security.passphrase'] = n.passphrase; }
        if (!sameSet(listOf(found['security.authentication-types']), authFor(n))) {
          diffs.push(`security ${found['security.authentication-types'] || '(none)'} → ${authFor(n).join(',')}`);
          set['security.authentication-types'] = authFor(n).join(',');
        }
      } else if (found['security-profile'] !== siteWifiProfile(install, n.id)) {
        ensureProfile(n);
        diffs.push(`security profile ${found['security-profile'] || '(none)'} → ${siteWifiProfile(install, n.id)}`);
        set['security-profile'] = siteWifiProfile(install, n.id);
        profileMoves.set(iface, siteWifiProfile(install, n.id));
      } else {
        const before = profileSteps.length;
        ensureProfile(n);
        if (profileSteps.length > before) diffs.push('password');
      }
      if (found['disabled'] === 'true') { diffs.push('was disabled'); set['disabled'] = 'no'; }
      const port = portOf(iface);
      if (port?.['dynamic'] === 'true' && (port['bridge'] !== bridge || (n.vlanId && filtering))) {
        blocked(`${iface} joins its bridge through its own settings (a dynamic port), which MTM doesn't change.`); continue;
      }
      // The VLAN row first: if it can't be had, nothing else for this SSID is queued.
      let vlanRowChanged = false;
      if (n.vlanId && filtering) {
        const before = JSON.stringify(rows.map(rowKey));
        const problem = joinVlan(iface, n.vlanId);
        if (problem) { blocked(problem); continue; }
        vlanRowChanged = JSON.stringify(rows.map(rowKey)) !== before;
      }
      if (n.vlanId && !filtering) {
        if (wifi && (found['datapath.vlan-id'] ?? '') !== String(n.vlanId)) {
          diffs.push(`VLAN ${found['datapath.vlan-id'] || 'none'} → ${n.vlanId}`); set['datapath.vlan-id'] = String(n.vlanId);
        }
        if (!wifi && (found['vlan-mode'] !== 'use-tag' || found['vlan-id'] !== String(n.vlanId))) {
          diffs.push(`VLAN ${found['vlan-mode'] === 'use-tag' ? found['vlan-id'] : 'none'} → ${n.vlanId}`);
          set['vlan-mode'] = 'use-tag'; set['vlan-id'] = String(n.vlanId);
        }
      }
      if (!port) {
        diffs.push(`not in a bridge → ${bridge}`);
        portSteps.push({ command: '/interface/bridge/port/add', params: { bridge, interface: iface, ...(n.vlanId && filtering ? { pvid: String(n.vlanId) } : {} as Row) }, description: `Put ${iface} in ${bridge}${n.vlanId && filtering ? `, VLAN ${n.vlanId} untagged (PVID)` : ''}` });
      } else if (port['dynamic'] !== 'true') {
        const portSet: Row = {};
        if (port['bridge'] !== bridge) { diffs.push(`bridge ${port['bridge']} → ${bridge}`); portSet['bridge'] = bridge; }
        if (n.vlanId && filtering && port['pvid'] !== String(n.vlanId)) { diffs.push(`VLAN ${port['pvid'] ?? '1'} → ${n.vlanId}`); portSet['pvid'] = String(n.vlanId); }
        if (Object.keys(portSet).length) {
          portSteps.push({ command: '/interface/bridge/port/set', params: { '.id': port['.id'], ...portSet }, description: `Set ${iface}'s bridge port: ${Object.entries(portSet).map(([k, v]) => `${k} ${v}`).join(', ')}` });
        }
      }
      if (vlanRowChanged && !diffs.some((d) => d.startsWith('VLAN'))) diffs.push(`VLAN ${n.vlanId} untagged in the bridge VLAN table`);
      if (n.vlanId && filtering && diffs.length) changes.push({ kind: 'port.vlan', port: iface, pvid: n.vlanId, tagged: [], untagged: [n.vlanId] });
      // Untagged: taken over. Ours under an old tag: the tag brought up to date.
      const adopt = !tagOf(found);
      const retag = !adopt && tagOf(found)?.install !== install;
      if (adopt || retag) set['comment'] = siteWifiTag(install, n.id);
      if (diffs.length === 0 && !adopt && !retag) continue;
      cell.state = adopt ? 'adopt' : 'update';
      cell.notes = [...cell.notes, ...diffs, ...(retag && diffs.length === 0 ? ['Site Wi-Fi tag brought up to date'] : [])];
      if (adopt) cautions.push(`${iface}${radio.name === iface ? ' (the radio itself)' : ` on ${radio.name}`} already broadcasts ${ssidOf(live, found) || n.ssid}: MTM takes it over${diffs.length ? ` and changes ${diffs.join(', ')}` : ''}.`);
      if (Object.keys(set).length) {
        ifaceSteps.push({ command: `${menu}/set`, params: { '.id': found['.id'] ?? iface, ...set }, description: `${adopt ? 'Take over' : 'Change'} ${iface} (${n.ssid})${diffs.length ? `: ${diffs.join(', ')}` : ''}` });
        changes.push({ kind: 'path-object.change', name: iface, what: `Changing SSID ${n.ssid}` });
      }
    }
  }

  // This install's SSIDs nobody wants now: removed. A radio's own SSID can't
  // be. Another MikroTik Manager's are left alone, and said so.
  const removals: SiteWifiPlan['removals'] = [];
  const removedNames = new Set<string>();
  for (const i of live.interfaces) {
    if (kept.has(i['name'])) continue;
    if (foreign(i)) {
      const t = tagOf(i)!;
      cautions.push(t.install
        ? `${i['name']} (${ssidOf(live, i)}) belongs to another MikroTik Manager: left alone.`
        : `${i['name']} (${ssidOf(live, i)}) carries an older Site Wi-Fi tag (${i['comment']}) for a network this site doesn't have: left alone, as it may be another MikroTik Manager's. Remove it by hand if it's left over.`);
      continue;
    }
    const id = ownedId(i);
    if (id === null) continue;
    if (!i['master-interface']) {
      cautions.push(`${i['name']} keeps ${ssidOf(live, i)}: MTM doesn't remove a radio's own SSID.`);
      continue;
    }
    removals.push({ iface: i['name'], ssid: ssidOf(live, i), radio: i['master-interface'] });
    removedNames.add(i['name']);
    for (const r of rows) {
      r.tagged = r.tagged.filter((p) => p !== i['name']);
      r.untagged = r.untagged.filter((p) => p !== i['name']);
    }
    const port = portOf(i['name']);
    if (port && port['dynamic'] !== 'true') removeSteps.push({ command: '/interface/bridge/port/remove', params: { '.id': port['.id'] }, description: `Take ${i['name']} out of ${port['bridge']}` });
    lateSteps.push({ command: `${menu}/remove`, params: { '.id': i['.id'] ?? i['name'] }, description: `Remove ${i['name']} (SSID ${ssidOf(live, i)}${ids.has(id) ? '' : ', no longer in the site\'s list'})` });
    changes.push({ kind: 'interface.disable', name: i['name'], disabled: true });
  }
  if (!wifi) {
    // In use once this plan has run: SSIDs moved to a new profile no longer hold the old one.
    const stillUsed = new Set(live.interfaces.filter((i) => !removedNames.has(i['name'])).map((i) => profileMoves.get(i['name']) ?? i['security-profile']));
    for (const p of live.securityProfiles) {
      // This install's, for a network gone; or an older name for one of ours, replaced.
      const name = p['name'] ?? '';
      const ownPrefix = `mtm-site-wifi-${install}-`;
      const own = name.startsWith(ownPrefix) && /^\d{1,9}$/.test(name.slice(ownPrefix.length)) ? Number(name.slice(ownPrefix.length)) : null;
      const old = /^mtm-site-wifi-(\d{1,9})$/.exec(name);
      const unwanted = (own !== null && !ids.has(own)) || (old && ids.has(Number(old[1])));
      if (unwanted && !stillUsed.has(p['name'])) {
        lateSteps.push({ command: '/interface/wireless/security-profiles/remove', params: { '.id': p['.id'] }, description: `Remove security profile ${p['name']}` });
      }
    }
  }

  // The bridge VLAN rows that changed. Removed SSIDs leave their rows before
  // they go, or the rows would list them by number.
  const vlanSteps: SiteWifiStep[] = [];
  const stripSteps: SiteWifiStep[] = [];
  for (const r of rows) {
    if (r.id && rowKey(r) === r.was) continue;
    const params = { tagged: r.tagged.join(','), untagged: r.untagged.join(',') };
    const vlanId = Number(r.vlanIds);
    if (!r.id) {
      vlanSteps.push({ command: '/interface/bridge/vlan/add', params: { bridge, 'vlan-ids': r.vlanIds, ...params }, description: `Add VLAN ${r.vlanIds} to ${bridge}: tagged ${params.tagged || 'nowhere'}, untagged ${params.untagged}` });
      cautions.push(`Bridge "${bridge}" gets VLAN ${r.vlanIds}, tagged on ${r.tagged.join(', ')}. The switch port this AP plugs into must carry VLAN ${r.vlanIds} tagged too.`);
      changes.push({ kind: 'vlan.add', bridge, vlanId, tagged: r.tagged, untagged: r.untagged });
      continue;
    }
    const onlyRemoved = (() => {
      const before = JSON.parse(r.was) as [string[], string[]];
      const gone = [...before[0], ...before[1]].filter((p) => !r.tagged.includes(p) && !r.untagged.includes(p));
      const added = [...r.tagged, ...r.untagged].filter((p) => !before[0].includes(p) && !before[1].includes(p));
      return added.length === 0 && gone.every((p) => removedNames.has(p));
    })();
    const step = { command: '/interface/bridge/vlan/set', params: { '.id': r.id, ...params }, description: `VLAN ${r.vlanIds} on ${bridge}: tagged ${params.tagged || 'nowhere'}, untagged ${params.untagged || 'nothing'}` };
    (onlyRemoved ? stripSteps : vlanSteps).push(step);
    if (Number.isInteger(vlanId) && String(vlanId) === r.vlanIds) changes.push({ kind: 'vlan.update', bridge, vlanId, tagged: r.tagged, untagged: r.untagged });
  }

  const steps = [...profileSteps, ...stripSteps, ...removeSteps, ...lateSteps.filter((s) => !s.command.includes('security-profiles')),
    ...ifaceSteps, ...portSteps, ...vlanSteps, ...lateSteps.filter((s) => s.command.includes('security-profiles'))];
  return { bridge, filtering, blocked: null, cells, removals, steps, cautions, change: { kind: 'batch', changes } };
}
