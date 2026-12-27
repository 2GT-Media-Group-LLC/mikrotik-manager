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
import { PRIMARY_KEYS, wifiSetting, type SiteWifiOriginal } from './siteWifiPrimary';

type Row = Record<string, string>;

export type SiteWifiBand = 'both' | '2ghz' | '5ghz';
export type SiteWifiSecurity = 'wpa' | 'wpa-wpa2' | 'wpa2' | 'wpa2-wpa3' | 'wpa3';
/** A radio's channel width, chosen per band for the whole site; null leaves the radios as they are. */
export type SiteWifiWidth = '20' | '20/40' | '20/40/80' | '20/40/80/160';
/**
 * The site's radio and roaming settings. Without CAPsMAN, APs can't hand a
 * client to each other (802.11r and 802.11k/v work only between APs one
 * RouterOS manages), so these help clients roam on their own instead.
 */
export interface SiteWifiRadioSettings {
  width2ghz: SiteWifiWidth | null;
  width5ghz: SiteWifiWidth | null;
  /** Dual-band networks: 2.4 GHz holds back its first probe replies, so dual-band clients find 5 GHz. */
  bandSteering: boolean;
  /** dBm: a client whose signal stays below it is disconnected, once, so it can pick a nearer AP. null: off. */
  roamSignal: number | null;
  /** 'spread': each AP's 2.4 GHz radio on channel 1, 6 or 11, in turn. null leaves the channels. */
  channels2ghz: 'spread' | null;
  /** 5 GHz radios skip radar (DFS) channels. Off leaves the radios as they are. */
  avoidDfs: boolean;
  /**
   * 802.11r on the site's SSIDs (wifi package). Without a controller it works
   * only between one AP's own radios, and some older devices won't join a
   * network that offers it, so it's off unless chosen.
   */
  fastRoaming: boolean;
  /**
   * 5 GHz radios may use the 5.9 GHz channels (169-177, where the radio has
   * them). Most phones and laptops can't, and an AP that picks one because it
   * looks empty has no 5 GHz clients, so they're left out unless chosen.
   */
  allowUnii4: boolean;
  /**
   * The network that goes on the radio itself in each band, replacing the SSID
   * it has (#705). null, the default: the radio's own SSID is left alone and
   * every network gets a virtual one.
   */
  primary2ghz: number | null;
  primary5ghz: number | null;
}
export const NO_RADIO_SETTINGS: SiteWifiRadioSettings = {
  width2ghz: null, width5ghz: null, bandSteering: false, roamSignal: null, channels2ghz: null, avoidDfs: false,
  fastRoaming: false, allowUnii4: false, primary2ghz: null, primary5ghz: null,
};
/** The first 5.9 GHz (UNII-4) channel, 169: most clients can't use it or any above it. */
export const UNII4_FROM = 5845;
/** 5 GHz channels without 5.9 GHz: all of them, or only those without radar. */
export const FREQ_5GHZ_NO_UNII4 = '5180-5825';
export const FREQ_5GHZ_NO_UNII4_NO_DFS = '5180-5240,5745-5825';
/** A frequency setting Site Wi-Fi wrote, so it may change it again. */
const OWN_5GHZ_FREQS = new Set([FREQ_5GHZ_NO_UNII4, FREQ_5GHZ_NO_UNII4_NO_DFS]);
/** The highest frequency a channel.frequency setting allows ("5180-5240,5745" → 5745), or null. */
export function maxFrequency(setting: string): number | null {
  const n = (setting.match(/\d{4}/g) ?? []).map(Number);
  return n.length ? Math.max(...n) : null;
}
/** The 2.4 GHz channels that don't overlap: 1, 6 and 11. */
export const SPREAD_2GHZ = ['2412', '2437', '2462'];
/** How long a client's signal can stay below roamSignal before it's disconnected. */
export const ROAM_GRACE = '10s';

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
  /** /interface/wifi/access-list/print (wifi only). */
  accessList?: Row[];
  /** wifi only: the profiles its interfaces may take settings from. */
  configurations?: Row[];
  datapaths?: Row[];
  securities?: Row[];
  /** The clients on it now. */
  registrations?: Row[];
  /**
   * For a takeover of a radio's own SSID (#705), read only when the plan has
   * one: the interfaces the manager's own connection rides on (null: couldn't
   * be told), and other managed devices connected to a radio's own SSID.
   */
  management?: { ports: string[] } | null;
  managedPeers?: { radio: string; name: string }[];
}

/** The site's choices for this AP that aren't on it: its opt-out, and what its radios had before. */
export interface SiteWifiPrimaryInput {
  /** This AP keeps its radios' own SSIDs, whatever the site chose. */
  keep: boolean;
  /** By radio; null: there is a record, but it can't be read. */
  originals: Record<string, SiteWifiOriginal | null>;
}
export const NO_PRIMARY: SiteWifiPrimaryInput = { keep: false, originals: {} };

export interface SiteWifiStep { command: string; params: Row; description: string }

/** replace: it goes on the radio itself, instead of the SSID there (#705). */
export type CellState = 'ok' | 'add' | 'update' | 'adopt' | 'replace' | 'blocked';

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

/** One radio setting the site sets: what it is, and what the site wants. */
export interface SiteWifiRadioChange {
  radio: string;
  band: '2ghz' | '5ghz';
  setting: 'width' | 'channel' | 'dfs' | 'frequency';
  /** As the radio has it set; empty: not set on the interface (a channel profile's, or RouterOS's default). */
  current: string;
  want: string;
  state: 'ok' | 'update' | 'blocked';
  note: string | null;
}

/** A radio's own SSID: taken over for one of the site's networks, or put back as it was (#705). */
export interface SiteWifiPrimaryChange {
  radio: string;
  band: '2ghz' | '5ghz';
  action: 'take' | 'restore';
  /** The SSID it broadcasts now, and the one it gets. */
  from: string;
  to: string;
  state: 'ok' | 'update' | 'blocked';
  note: string | null;
}

export interface SiteWifiPlan {
  bridge: string | null;
  filtering: boolean;
  /** Why nothing can be done on this AP at all. */
  blocked: string | null;
  cells: SiteWifiCell[];
  /** MTM's SSIDs no longer wanted, removed. */
  removals: { iface: string; ssid: string; radio: string }[];
  /** Radio settings the site sets: channel width, 2.4 GHz channel, radar channels. */
  radioChanges: SiteWifiRadioChange[];
  /** The weak-signal rules (roamSignal), one per network on this AP. */
  roamRules: { networkId: number; ssid: string; state: 'ok' | 'add' | 'update' }[];
  primary: SiteWifiPrimaryChange[];
  /** What to record before writing: radios being taken over, as they are now. Holds passwords. */
  record: Record<string, SiteWifiOriginal>;
  /** Radios whose record goes once the change stands. */
  forget: string[];
  /** It changes a radio's own SSID: plan again with `management` and `managedPeers` read. */
  needsPath: boolean;
  steps: SiteWifiStep[];
  /** What to read before applying: bridge VLAN changes, SSIDs taken over. */
  cautions: string[];
  /** For Change Guard's prediction. */
  change: PlannedChange;
}

export const SITE_WIFI_TAG_PREFIX = 'mtm-site-wifi:';
/**
 * The comment on an SSID MTM made: `mtm-site-wifi:<install>:<network>`. The
 * install (8 hex, one per MikroMan) is there because two managers can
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
/** The access-list rule that disconnects a weak client of one network (roamSignal). */
export const SITE_WIFI_ROAM_PREFIX = 'mtm-site-wifi-roam:';
export const siteWifiRoamTag = (install: string, id: number): string => `${SITE_WIFI_ROAM_PREFIX}${install}:${id}`;
/** An SSID as a whole-name regular expression, for the access list's ssid-regexp. */
export const ssidRegexp = (ssid: string): string => `^${ssid.replace(/[\\^$.|?*+()[\]{}]/g, '\\$&')}$`;
/** The legacy security profile shared by one network's SSIDs on an AP. */
export const siteWifiProfile = (install: string, id: number): string => `mtm-site-wifi-${install}-${id}`;

/** Only these writes; DeviceCollector.writeSiteWifi refuses anything else. */
export const SITE_WIFI_WRITE_COMMANDS = new Set([
  '/interface/wifi/add', '/interface/wifi/set', '/interface/wifi/remove',
  // Only to give a 5 GHz radio its channel choice back (channel.frequency).
  '/interface/wifi/unset',
  '/interface/wireless/add', '/interface/wireless/set', '/interface/wireless/remove',
  '/interface/wireless/security-profiles/add', '/interface/wireless/security-profiles/set',
  '/interface/wireless/security-profiles/remove',
  '/interface/bridge/port/add', '/interface/bridge/port/set', '/interface/bridge/port/remove',
  '/interface/bridge/vlan/add', '/interface/bridge/vlan/set',
  '/interface/wifi/access-list/add', '/interface/wifi/access-list/set', '/interface/wifi/access-list/remove',
]);

const BANDS: SiteWifiBand[] = ['both', '2ghz', '5ghz'];
export const SITE_WIFI_SECURITIES: SiteWifiSecurity[] = ['wpa', 'wpa-wpa2', 'wpa2', 'wpa2-wpa3', 'wpa3'];
const WIDTHS_2GHZ: SiteWifiWidth[] = ['20', '20/40'];
const WIDTHS_5GHZ: SiteWifiWidth[] = ['20', '20/40', '20/40/80', '20/40/80/160'];

/** The PSK authentication types a security choice means. */
export function siteWifiAuthTypes(security: SiteWifiSecurity): string[] {
  switch (security) {
    case 'wpa': return ['wpa-psk'];
    case 'wpa-wpa2': return ['wpa-psk', 'wpa2-psk'];
    case 'wpa2': return ['wpa2-psk'];
    case 'wpa2-wpa3': return ['wpa2-psk', 'wpa3-psk'];
    case 'wpa3': return ['wpa3-psk'];
  }
}
/**
 * WPA (v1) devices can only use TKIP, so the choices that offer WPA add it next
 * to AES, with TKIP as the group cipher every client then shares. RouterOS
 * otherwise offers CCMP only, and WPA lets in nothing WPA2 doesn't.
 */
export function siteWifiTkip(security: SiteWifiSecurity): boolean {
  return security === 'wpa' || security === 'wpa-wpa2';
}

export const SITE_WIFI_SECURITY_LABEL: Record<SiteWifiSecurity, string> = {
  wpa: 'WPA', 'wpa-wpa2': 'WPA/WPA2', wpa2: 'WPA2', 'wpa2-wpa3': 'WPA2/WPA3', wpa3: 'WPA3',
};

/** The radio settings form, checked: empty or null leaves a band as it is. */
export function parseSiteWifiRadioSettings(body: unknown): { settings: SiteWifiRadioSettings } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const pick = (v: unknown, allowed: SiteWifiWidth[], band: string): SiteWifiWidth | null | { error: string } => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v === 'string' && (allowed as string[]).includes(v)) return v as SiteWifiWidth;
    return { error: `The ${band} channel width is ${allowed.map((w) => `${w} MHz`).join(', ')}, or empty to leave it.` };
  };
  const w2 = pick(b.width_2ghz, WIDTHS_2GHZ, '2.4 GHz');
  if (w2 && typeof w2 === 'object') return w2;
  const w5 = pick(b.width_5ghz, WIDTHS_5GHZ, '5 GHz');
  if (w5 && typeof w5 === 'object') return w5;
  let roamSignal: number | null = null;
  if (b.roam_signal !== undefined && b.roam_signal !== null && b.roam_signal !== '') {
    const v = Number(b.roam_signal);
    if (!Number.isInteger(v) || v < -90 || v > -60) return { error: 'The signal to disconnect at is a whole number from -90 to -60 dBm, or empty for off.' };
    roamSignal = v;
  }
  const c2 = b.channels_2ghz;
  if (c2 !== undefined && c2 !== null && c2 !== '' && c2 !== 'spread') return { error: 'The 2.4 GHz channels are "spread", or empty to leave them.' };
  const primary = (v: unknown): number | null | undefined => {
    if (v === undefined || v === null || v === '') return null;
    return Number.isInteger(v) && (v as number) > 0 ? v as number : undefined;
  };
  const p2 = primary(b.primary_2ghz);
  const p5 = primary(b.primary_5ghz);
  if (p2 === undefined || p5 === undefined) return { error: 'The network for the radio\'s own SSID is one of the site\'s networks, or empty to leave the radios\' own SSIDs alone.' };
  return {
    settings: {
      width2ghz: w2, width5ghz: w5, primary2ghz: p2, primary5ghz: p5,
      bandSteering: b.band_steering === true, roamSignal,
      channels2ghz: c2 === 'spread' ? 'spread' : null,
      avoidDfs: b.avoid_dfs === true,
      fastRoaming: b.fast_roaming === true,
      allowUnii4: b.allow_unii4 === true,
    },
  };
}

/** The width as each package writes it; legacy wireless names the extension channels. */
export function widthValue(pkg: 'wifi' | 'wireless', w: SiteWifiWidth): string {
  if (pkg === 'wifi') return `${w}mhz`;
  // Every extension channel ("X"): the radio picks where the wider channel goes.
  const ext = w === '20' ? '' : `-${'X'.repeat(w === '20/40' ? 2 : w === '20/40/80' ? 4 : 8)}`;
  return `${w}mhz${ext}`;
}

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
  if (!SITE_WIFI_SECURITIES.includes(security)) return { error: 'Security is WPA, WPA/WPA2, WPA2, WPA2/WPA3 or WPA3.' };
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
const isOn = (v: string | undefined) => v === 'true' || v === 'yes';
/** A legacy profile value as RouterOS prints it; lists come back in its own order. */
const sameValue = (key: string, have: string | undefined, want: string) =>
  /ciphers$|authentication-types$/.test(key) ? sameSet(listOf(have), listOf(want)) : (have ?? '') === want;
/** Radar (DFS) channels: 5250 to 5730 MHz (UNII-2 and 2C) in every regulatory domain that has them. */
const isDfs = (mhz: number) => mhz > 5250 && mhz < 5730;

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

/** What a legacy security profile carries for a choice; null: the legacy package can't. */
function legacyAuth(security: SiteWifiSecurity): string | null {
  if (security === 'wpa3') return null;
  return siteWifiAuthTypes(security === 'wpa2-wpa3' ? 'wpa2' : security).join(',');
}

/** The widths a wifi-package radio says it can do in a band ("5ghz-ax:20mhz,20/40mhz,..."). */
function radioWidths(bands: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of (bands ?? '').split(',')) {
    const w = part.includes(':') ? part.slice(part.indexOf(':') + 1) : part;
    if (/mhz$/.test(w.trim())) out.add(w.trim());
  }
  return out;
}

/**
 * `apIndex`: this AP's place among the site's APs (by name), so a 2.4 GHz
 * spread gives neighbours different channels.
 */
export function planSiteWifi(networks: SiteWifiNetwork[], live: SiteWifiLive, install: string,
  radioSettings: SiteWifiRadioSettings = NO_RADIO_SETTINGS, apIndex = 0, primaryInput: SiteWifiPrimaryInput = NO_PRIMARY): SiteWifiPlan {
  const radios = radiosOf(live);
  const bridge = chooseBridge(live, radios);
  const bridgeRow = live.bridges.find((b) => b['name'] === bridge);
  const filtering = bridgeRow?.['vlan-filtering'] === 'true';
  const empty: SiteWifiPlan = { bridge, filtering, blocked: null, cells: [], removals: [], radioChanges: [], roamRules: [], primary: [], record: {}, forget: [], needsPath: false, steps: [], cautions: [], change: { kind: 'batch', changes: [] } };
  if (radios.length === 0) return { ...empty, blocked: 'No radios of its own.' };
  if (!bridge) {
    return { ...empty, blocked: live.bridges.length === 0
      ? 'It has no bridge to put the SSIDs in.'
      : 'MikroMan can\'t tell which bridge its Wi-Fi belongs in: put a radio in a bridge first.' };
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
  const authFor = (n: SiteWifiNetwork) => siteWifiAuthTypes(n.security);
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
  /** What changes in the profile, if it's changed now. */
  const ensureProfile = (n: SiteWifiNetwork): string[] => {
    if (wifi || profileReady.has(n.id)) return [];
    profileReady.add(n.id);
    const name = siteWifiProfile(install, n.id);
    const auth = legacyAuth(n.security) ?? 'wpa2-psk';
    const want = legacyProfileParams(n.passphrase, auth, siteWifiTkip(n.security));
    const have = live.securityProfiles.find((p) => p['name'] === name);
    if (!have) {
      const label = auth === 'wpa-psk' ? 'WPA' : auth === 'wpa-psk,wpa2-psk' ? 'WPA/WPA2' : 'WPA2';
      profileSteps.push({ command: '/interface/wireless/security-profiles/add', params: { name, ...want }, description: `Add security profile ${name} (${label}) for ${n.ssid}` });
    } else if (Object.entries(want).some(([k, v]) => !sameValue(k, have[k], v))) {
      profileSteps.push({ command: '/interface/wireless/security-profiles/set', params: { '.id': have['.id'], ...want }, description: `Update security profile ${name} for ${n.ssid}` });
      const authChanged = !sameSet(listOf(have['authentication-types']), listOf(auth));
      // Both keys are the one passphrase; a WPA key added for WPA/WPA2 isn't a new password.
      const keyChanged = (have['wpa2-pre-shared-key'] ?? '') !== want['wpa2-pre-shared-key'];
      const differs = new Set(Object.entries(want).filter(([k, v]) => !sameValue(k, new Map(Object.entries(have)).get(k), v)).map(([k]) => k));
      const otherChanged = [...differs].some((k) => !/pre-shared-key|authentication-types/.test(k));
      return [
        ...(authChanged ? [`security ${have['authentication-types'] || '(none)'} → ${auth}`] : []),
        ...(keyChanged ? ['password'] : []),
        ...(otherChanged && !authChanged && !keyChanged ? ['security profile settings'] : []),
      ];
    }
    return [];
  };

  /** Make `iface` an untagged member of VLAN `vlan` in the working rows; a problem as text. */
  const joinVlan = (iface: string, vlan: number): string | null => {
    for (const r of rows) {
      if (r.vlanIds !== String(vlan) && r.untagged.includes(iface)) r.untagged = r.untagged.filter((p) => p !== iface);
    }
    let row = rows.find((r) => r.vlanIds === String(vlan));
    if (!row) {
      const problem = vlanRowProblem(vlan);
      if (problem) return problem;
      row = { id: null, vlanIds: String(vlan), tagged: [...trunks], untagged: [], was: '' };
      rows.push(row);
    }
    row.tagged = row.tagged.filter((p) => p !== iface);
    if (!row.untagged.includes(iface)) row.untagged.push(iface);
    return null;
  };

  /** Why the bridge can't have a row of its own for a VLAN. */
  const vlanRowProblem = (vlan: number): string | null => {
    if (rows.some((r) => r.vlanIds === String(vlan))) return null;
    const shared = rows.find((r) => expandVlanIds(r.vlanIds).includes(vlan));
    if (shared) return `VLAN ${vlan} shares a row with other VLANs on ${bridge} (${shared.vlanIds}). Split it under VLANs first.`;
    if (trunks.length === 0) return `No port of ${bridge} is tagged in any VLAN yet, so MikroMan can't tell which is the uplink. Tag VLAN ${vlan} on it first.`;
    return null;
  };

  /** The VLAN a network needs on this AP's bridge, or why it can't have it. */
  const vlanProblem = (n: SiteWifiNetwork): string | null => {
    if (!n.vlanId || filtering) return null;
    if (live.qcomAc) return `The wifi-qcom-ac package can't tag a VLAN on an SSID, and VLAN filtering is off on ${bridge}. Turn it on (Bridges tab) first; MikroMan doesn't turn it on by itself.`;
    return null;
  };

  /** Band steering: on the 2.4 GHz SSIDs of a network that's on both bands (wifi package). */
  const probeDelay = (n: SiteWifiNetwork, band: '2ghz' | '5ghz') => radioSettings.bandSteering && n.band === 'both' && band === '2ghz';
  if (!wifi && radioSettings.bandSteering) cautions.push('Legacy wireless has no band steering: left off here.');

  // The radios' own SSIDs (#705): which network each radio carries itself, and
  // which radios get back what they had. Settled first, as every network's
  // place on the radio depends on it.
  const profiles = { configurations: live.configurations ?? [], datapaths: live.datapaths ?? [], securities: live.securities ?? [] };
  const setting = (row: Row, wifiKey: string, legacyKey: string): string =>
    (wifi ? wifiSetting(row, wifiKey, profiles) : new Map(Object.entries(row)).get(legacyKey) ?? '');
  const ssidNow = (row: Row) => setting(row, 'configuration.ssid', 'ssid');
  /** The VLAN the SSID tags by itself, if any. */
  const ownVlan = (row: Row): string => {
    if (!wifi && row['vlan-mode'] !== 'use-tag' && row['vlan-mode'] !== 'use-service-tag') return '';
    const v = setting(row, 'datapath.vlan-id', 'vlan-id');
    return v === 'none' || v === '0' ? '' : v;
  };
  const isOpen = (row: Row): boolean => {
    if (!wifi) return (live.securityProfiles.find((p) => p['name'] === row['security-profile'])?.['mode'] ?? 'none') === 'none';
    return listOf(setting(row, 'security.authentication-types', '')).every((t) => t === 'owe');
  };
  const staticRows = live.bridgeVlans.filter((r) => r['bridge'] === bridge && r['dynamic'] !== 'true');
  const originalOf = (row: Row): SiteWifiOriginal => {
    const has = new Map(Object.entries(row));
    const port = portOf(row['name']);
    return {
      pkg: live.pkg, ssid: ssidNow(row), open: isOpen(row),
      iface: Object.fromEntries(PRIMARY_KEYS[live.pkg].map((k) => [k, has.get(k) ?? null])),
      port: port && port['dynamic'] !== 'true' ? { pvid: port['pvid'] ?? null, frameTypes: port['frame-types'] ?? null } : null,
      tagged: staticRows.filter((r) => listOf(r['tagged']).includes(row['name'])).map((r) => r['vlan-ids'] ?? ''),
      untagged: staticRows.filter((r) => listOf(r['untagged']).includes(row['name'])).map((r) => r['vlan-ids'] ?? ''),
    };
  };
  const clientsOn = (radio: string) => (live.registrations ?? []).filter((r) => r['interface'] === radio).length;
  const clientsText = (radio: string) => { const n = clientsOn(radio); return n ? ` (${n} on it now)` : ''; };
  /** Why the SSID of a radio itself can't be changed by the site, in either direction. */
  const radioProblem = (radio: Radio): string | null => {
    const on = live.interfaces.filter((i) => i['name'] === radio.name || i['master-interface'] === radio.name);
    if (radio.capsman) return `${radio.name} is provisioned by CAPsMAN.`;
    const station = on.find((i) => /^station/.test((wifi ? setting(i, 'configuration.mode', '') : i['mode']) ?? ''));
    if (station) return `${station['name']} is a station (an uplink)${station['name'] === radio.name ? '' : ` on ${radio.name}`}, so the radio follows another access point.`;
    if (!wifi && row(radio)['wds-mode'] && row(radio)['wds-mode'] !== 'disabled') return `${radio.name} uses WDS (${row(radio)['wds-mode']}), so other access points may connect through its SSID.`;
    if (live.management === null) return 'MikroMan couldn\'t tell which way it reaches this access point, so it leaves the radio\'s own SSID alone.';
    const names = new Set(on.map((i) => i['name']));
    if (live.management?.ports.some((p) => names.has(p))) return `MikroMan reaches this access point through ${radio.name}, so changing its SSID would cut it off.`;
    const peers = (live.managedPeers ?? []).filter((p) => p.radio === radio.name).map((p) => p.name);
    if (peers.length) return `${[...new Set(peers)].join(', ')} ${peers.length === 1 ? 'is' : 'are'} connected through ${radio.name}'s SSID and would be cut off.`;
    return null;
  };
  const row = (radio: Radio): Row => live.interfaces.find((i) => i['name'] === radio.name)!;
  /** Why network `n` can't take the place of the SSID on a radio. */
  const takeProblem = (radio: Radio, n: SiteWifiNetwork): string | null => {
    const r = row(radio);
    const base = radioProblem(radio);
    if (base) return base;
    if (foreign(r)) return `${radio.name} already broadcasts ${ssidNow(r)} for another MikroMan.`;
    const theirs = live.interfaces.find((i) => i['master-interface'] === radio.name && foreign(i) && ssidOf(live, i) === n.ssid);
    if (theirs) return `${theirs['name']} already broadcasts ${n.ssid} for another MikroMan.`;
    const mode = wifi ? setting(r, 'configuration.mode', '') : r['mode'] ?? '';
    if (!(wifi ? ['', 'ap'] : ['', 'ap-bridge', 'bridge']).includes(mode)) return `${radio.name} is in ${mode} mode, not an ordinary access point.`;
    const port = portOf(radio.name);
    if (!port) return `${radio.name} isn't in a bridge, so something else may be using it. Put it in ${bridge} first.`;
    if (port['bridge'] !== bridge) return `${radio.name} is in ${port['bridge']}, not ${bridge}.`;
    if (port['dynamic'] === 'true' && filtering && (n.vlanId || (port['pvid'] ?? '1') !== '1')) return `${radio.name} joins its bridge through its own settings (a dynamic port), which MikroMan doesn't change.`;
    const vlan = vlanProblem(n) ?? (n.vlanId && filtering ? vlanRowProblem(n.vlanId) : null);
    if (vlan) return vlan;
    if (!wifi && n.security === 'wpa3') return 'Legacy wireless has no WPA3.';
    // A password the account can't read would be lost for good.
    if (wifi && !r['security.passphrase'] && listOf(r['security.authentication-types']).some((t) => /psk/.test(t))
      && !setting(r, 'security.passphrase', '')) {
      return `MikroMan can't read ${radio.name}'s password, so it couldn't put it back later. Its login needs the sensitive policy.`;
    }
    return null;
  };

  const primary: SiteWifiPrimaryChange[] = [];
  const record: SiteWifiPlan['record'] = {};
  const forget: string[] = [];
  let needsPath = false;
  /** The network each radio carries itself. */
  const assigned = new Map<string, SiteWifiNetwork>();
  /** Radios going back to what they had. */
  const restoring = new Map<string, SiteWifiOriginal>();
  for (const radio of radios) {
    const r = row(radio);
    const hasRecord = Object.keys(primaryInput.originals).includes(radio.name);
    // Ours by this install's own tag only: it is what makes a record apply.
    const taken = tagOf(r)?.install === install;
    if (hasRecord && !taken) forget.push(radio.name);
    if (radio.band !== '2ghz' && radio.band !== '5ghz') continue;
    const band = radio.band;
    const rec = hasRecord && taken ? new Map(Object.entries(primaryInput.originals)).get(radio.name) : undefined;
    const here = networks.filter((n) => n.band === 'both' || n.band === band);
    const chosenId = band === '2ghz' ? radioSettings.primary2ghz : radioSettings.primary5ghz;
    const chosen = primaryInput.keep || chosenId === null ? undefined : here.find((n) => n.id === chosenId);
    // Nothing chosen, but what it had is one of the site's networks now: that
    // one stays on the radio, rather than twice on the air.
    const want = chosen ?? (rec ? here.find((n) => n.ssid === rec.ssid) : undefined);
    const from = ssidNow(r);
    if (want) {
      const entry: SiteWifiPrimaryChange = { radio: radio.name, band, action: 'take', from, to: want.ssid, state: 'ok', note: null };
      primary.push(entry);
      if (!(taken && ownedId(r) === want.id)) {
        const replaces = from !== want.ssid;
        entry.state = 'update';
        if (replaces) {
          needsPath = true;
          const problem = takeProblem(radio, want);
          if (problem) {
            entry.state = 'blocked';
            entry.note = `${radio.name} keeps ${from || 'its own SSID'}: ${problem}`;
            continue;
          }
        }
        if (!rec) {
          record[radio.name] = originalOf(r);
          const stale = forget.indexOf(radio.name);
          if (stale >= 0) forget.splice(stale, 1);
        }
      }
      assigned.set(radio.name, want);
      continue;
    }
    if (!hasRecord || !taken) continue;
    needsPath = true;
    const entry: SiteWifiPrimaryChange = { radio: radio.name, band, action: 'restore', from, to: rec?.ssid ?? '', state: 'update', note: null };
    primary.push(entry);
    const byHand = 'Set it by hand and clear its comment.';
    const problem = !rec ? `what it had before can't be read. ${byHand}`
      : rec.pkg !== live.pkg ? `it had another Wi-Fi package when that was recorded. ${byHand}`
        : !wifi && !live.securityProfiles.some((p) => p['name'] === rec.iface['security-profile'])
          ? `its security profile ${rec.iface['security-profile'] ?? ''} is gone. ${byHand}`
          : radioProblem(radio);
    if (problem) {
      entry.state = 'blocked';
      entry.note = `${radio.name} keeps ${from}: ${problem}`;
    } else restoring.set(radio.name, rec!);
  }

  const removals: SiteWifiPlan['removals'] = [];
  const removedNames = new Set<string>();
  /** Take a virtual SSID off the AP: out of its VLAN rows and bridge, then gone. */
  const removeIface = (i: Row, why: string) => {
    removals.push({ iface: i['name'], ssid: ssidOf(live, i), radio: i['master-interface'] });
    removedNames.add(i['name']);
    for (const r of rows) {
      r.tagged = r.tagged.filter((p) => p !== i['name']);
      r.untagged = r.untagged.filter((p) => p !== i['name']);
    }
    const port = portOf(i['name']);
    if (port && port['dynamic'] !== 'true') removeSteps.push({ command: '/interface/bridge/port/remove', params: { '.id': port['.id'] }, description: `Take ${i['name']} out of ${port['bridge']}` });
    lateSteps.push({ command: `${menu}/remove`, params: { '.id': i['.id'] ?? i['name'] }, description: `Remove ${i['name']} (SSID ${ssidOf(live, i)}${why})` });
    changes.push({ kind: 'interface.disable', name: i['name'], disabled: true });
  };
  /** The virtual SSIDs of a network its radio now carries itself. */
  const doubles = (radio: string, n: SiteWifiNetwork) => live.interfaces.filter((i) => i['master-interface'] === radio
    && (ownedId(i) === n.id || (!tagOf(i) && ssidOf(live, i) === n.ssid)));
  for (const [radio, n] of assigned) counts.set(radio, (counts.get(radio) ?? 0) - doubles(radio, n).length);

  const kept = new Set<string>();
  /** Legacy SSIDs this plan moves to another security profile. */
  const profileMoves = new Map<string, string>();
  for (const n of networks) {
    const want = radios.filter((r) => (r.band === '2ghz' || r.band === '5ghz') && (n.band === 'both' || n.band === r.band));
    for (const radio of want) {
      const band = radio.band as '2ghz' | '5ghz';
      // On the radio itself, or, where another network has that place or the
      // radio gets its own SSID back, on a virtual one only.
      const isPrimary = assigned.get(radio.name) === n;
      const spoken = assigned.has(radio.name) || restoring.has(radio.name);
      const on = live.interfaces.filter((i) => (i['name'] === radio.name && !spoken) || i['master-interface'] === radio.name);
      const mine = on.find((i) => ownedId(i) === n.id);
      const found = isPrimary ? live.interfaces.find((i) => i['name'] === radio.name) : mine ?? on.find((i) => !tagOf(i) && ssidOf(live, i) === n.ssid);
      // The same SSID run by another MikroMan: not taken over, and not doubled.
      const theirs = found ? undefined : on.find((i) => foreign(i) && ssidOf(live, i) === n.ssid);
      const cell: SiteWifiCell = { networkId: n.id, radio: radio.name, band, state: 'ok', iface: (found ?? theirs)?.['name'] ?? null, notes: [] };
      cells.push(cell);
      if (found) kept.add(found['name']);
      const extra = isPrimary ? doubles(radio.name, n) : [];
      for (const i of extra) kept.add(i['name']);
      const blocked = (why: string) => { cell.state = 'blocked'; cell.notes = [why]; };
      if (theirs) {
        blocked(`${theirs['name']} already broadcasts ${n.ssid} for another MikroMan (its comment is ${theirs['comment']}). Remove it there, or clear that comment to let this one take it over.`);
        continue;
      }
      if (radio.capsman) { blocked(`${radio.name} is provisioned by CAPsMAN.`); continue; }
      if (radio.station) { blocked(`${radio.name} is a station (an uplink), not an access point.`); continue; }
      const vp = vlanProblem(n);
      if (vp) { blocked(vp); continue; }
      if (!wifi && n.security === 'wpa3') { blocked('Legacy wireless has no WPA3. Choose WPA2/WPA3 to have it here as WPA2.'); continue; }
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
            ...(siteWifiTkip(n.security) ? { 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'tkip' } : {}),
            ...(tagOwn ? { 'datapath.vlan-id': String(n.vlanId) } : {}),
            ...(probeDelay(n, band) ? { 'steering.2g-probe-delay': 'yes' } : {}),
            ...(radioSettings.fastRoaming ? { 'security.ft': 'yes' } : {}),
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
      /** Being put on the radio itself now, rather than there already. */
      const taking = isPrimary && !(tagOf(found)?.install === install && ownedId(found) === n.id);
      const before = isPrimary ? ssidNow(found) : '';
      const replaces = taking && before !== n.ssid;
      if (ssidOf(live, found) !== n.ssid) { diffs.push(`SSID ${ssidOf(live, found) || before || '(none)'} → ${n.ssid}`); set[wifi ? 'configuration.ssid' : 'ssid'] = n.ssid; }
      if (wifi) {
        if ((found['security.passphrase'] ?? '') !== n.passphrase) { diffs.push('password'); set['security.passphrase'] = n.passphrase; }
        if (!sameSet(listOf(found['security.authentication-types']), authFor(n))) {
          diffs.push(`security ${found['security.authentication-types'] || '(none)'} → ${authFor(n).join(',')}`);
          set['security.authentication-types'] = authFor(n).join(',');
        }
        // TKIP is on for the WPA choices and off for the rest; other ciphers set by hand stay.
        const ciphers = listOf(found['security.encryption']);
        const group = found['security.group-encryption'] ?? '';
        if (siteWifiTkip(n.security)) {
          if (!ciphers.includes('tkip') || group !== 'tkip') {
            diffs.push('TKIP off → on');
            if (!ciphers.includes('tkip')) set['security.encryption'] = [...(ciphers.length ? ciphers : ['ccmp']), 'tkip'].join(',');
            if (group !== 'tkip') set['security.group-encryption'] = 'tkip';
          }
        } else if (ciphers.includes('tkip') || group === 'tkip') {
          diffs.push('TKIP on → off');
          if (ciphers.includes('tkip')) set['security.encryption'] = ciphers.filter((c) => c !== 'tkip').join(',') || 'ccmp';
          if (group === 'tkip') set['security.group-encryption'] = 'ccmp';
        }
        const probe = probeDelay(n, band);
        if (isOn(found['steering.2g-probe-delay']) !== probe) {
          diffs.push(`band steering ${probe ? 'off → on' : 'on → off'}`);
          set['steering.2g-probe-delay'] = probe ? 'yes' : 'no';
        }
        // Fast roaming is the site's choice either way, so a value left from
        // a hand setup or a CAPsMAN trial doesn't stay on unseen.
        const ft = radioSettings.fastRoaming;
        if (isOn(found['security.ft']) !== ft) {
          diffs.push(`fast roaming ${ft ? 'off → on' : 'on → off'}`);
          set['security.ft'] = ft ? 'yes' : 'no';
        }
        if (!ft && isOn(found['security.ft-over-ds'])) set['security.ft-over-ds'] = 'no';
      } else if (found['security-profile'] !== siteWifiProfile(install, n.id)) {
        ensureProfile(n);
        diffs.push(`security profile ${found['security-profile'] || '(none)'} → ${siteWifiProfile(install, n.id)}`);
        set['security-profile'] = siteWifiProfile(install, n.id);
        profileMoves.set(iface, siteWifiProfile(install, n.id));
      } else {
        diffs.push(...ensureProfile(n));
      }
      // A radio somebody switched off stays off (the note above says so).
      if (found['disabled'] === 'true' && !isPrimary) { diffs.push('was disabled'); set['disabled'] = 'no'; }
      if (taking && (wifi ? !!found['configuration'] || isOn(found['configuration.hide-ssid']) : isOn(found['hide-ssid']))) {
        if (isOn(setting(found, 'configuration.hide-ssid', 'hide-ssid'))) diffs.push('hidden → shown');
        set[wifi ? 'configuration.hide-ssid' : 'hide-ssid'] = 'no';
      }
      if (isPrimary && ownVlan(found) && (!n.vlanId || filtering)) {
        diffs.push(`VLAN tag ${ownVlan(found)} → none`);
        if (wifi) set['datapath.vlan-id'] = 'none'; else set['vlan-mode'] = 'no-tag';
      }
      const port = portOf(iface);
      if (port?.['dynamic'] === 'true' && (port['bridge'] !== bridge || (n.vlanId && filtering))) {
        blocked(`${iface} joins its bridge through its own settings (a dynamic port), which MikroMan doesn't change.`); continue;
      }
      // The VLAN row first: if it can't be had, nothing else for this SSID is queued.
      let vlanRowChanged = false;
      if (n.vlanId && filtering) {
        const before = JSON.stringify(rows.map(rowKey));
        const problem = joinVlan(iface, n.vlanId);
        if (problem) { blocked(problem); continue; }
        vlanRowChanged = JSON.stringify(rows.map(rowKey)) !== before;
      }
      // A radio left on another VLAN joins the bridge's own network, as a new SSID would.
      const leaves = isPrimary && !n.vlanId && filtering && !!port && port['dynamic'] !== 'true';
      if (leaves) {
        for (const r of rows) {
          if (r.vlanIds === '1' || (!r.untagged.includes(iface) && !r.tagged.includes(iface))) continue;
          r.untagged = r.untagged.filter((p) => p !== iface);
          r.tagged = r.tagged.filter((p) => p !== iface);
          vlanRowChanged = true;
        }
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
        if (leaves && (port['pvid'] ?? '1') !== '1') { diffs.push(`VLAN ${port['pvid']} → none`); portSet['pvid'] = '1'; changes.push({ kind: 'port.vlan', port: iface, pvid: 1, tagged: [], untagged: [] }); }
        if (isPrimary && port['frame-types'] === 'admit-only-vlan-tagged') { diffs.push('tagged frames only → all'); portSet['frame-types'] = 'admit-all'; }
        if (Object.keys(portSet).length) {
          portSteps.push({ command: '/interface/bridge/port/set', params: { '.id': port['.id'], ...portSet }, description: `Set ${iface}'s bridge port: ${Object.entries(portSet).map(([k, v]) => `${k} ${v}`).join(', ')}` });
        }
      }
      if (vlanRowChanged && !diffs.some((d) => d.startsWith('VLAN'))) diffs.push(n.vlanId ? `VLAN ${n.vlanId} untagged in the bridge VLAN table` : 'taken out of the bridge VLAN table');
      if (n.vlanId && filtering && diffs.length) changes.push({ kind: 'port.vlan', port: iface, pvid: n.vlanId, tagged: [], untagged: [n.vlanId] });
      // Untagged: taken over. Ours under an old tag: the tag brought up to date.
      for (const i of extra) { kept.delete(i['name']); removeIface(i, `: ${radio.name} carries it itself now`); }
      const adopt = !tagOf(found);
      const retag = !adopt && tagOf(found)?.install !== install;
      if (adopt || retag || taking) set['comment'] = siteWifiTag(install, n.id);
      if (diffs.length === 0 && !adopt && !retag && !taking) continue;
      cell.state = replaces ? 'replace' : adopt ? 'adopt' : 'update';
      cell.notes = [...cell.notes, ...diffs, ...(retag && diffs.length === 0 ? ['Site Wi-Fi tag brought up to date'] : [])];
      if (replaces) cautions.push(`${iface} (the radio itself) stops broadcasting ${before || 'its own SSID'} and broadcasts ${n.ssid} instead. Every device on ${before || 'it'}${clientsText(iface)} drops, and can't come back unless it knows ${n.ssid}.`);
      else if (adopt) cautions.push(`${iface}${radio.name === iface ? ' (the radio itself)' : ` on ${radio.name}`} already broadcasts ${ssidOf(live, found) || n.ssid}: MikroMan takes it over${diffs.length ? ` and changes ${diffs.join(', ')}` : ''}.`);
      if (Object.keys(set).length) {
        ifaceSteps.push({ command: `${menu}/set`, params: { '.id': found['.id'] ?? iface, ...set }, description: `${replaces ? 'Replace the SSID of' : adopt ? 'Take over' : 'Change'} ${iface} (${n.ssid})${diffs.length ? `: ${diffs.join(', ')}` : ''}` });
        changes.push({ kind: 'path-object.change', name: iface, what: `Changing SSID ${n.ssid}` });
      }
    }
  }

  // This install's SSIDs nobody wants now: removed. A radio's own SSID can't
  // be. Another MikroMan's are left alone, and said so.
  for (const i of live.interfaces) {
    if (kept.has(i['name']) || removedNames.has(i['name']) || restoring.has(i['name'])) continue;
    if (foreign(i)) {
      const t = tagOf(i)!;
      cautions.push(t.install
        ? `${i['name']} (${ssidOf(live, i)}) belongs to another MikroMan: left alone.`
        : `${i['name']} (${ssidOf(live, i)}) carries an older Site Wi-Fi tag (${i['comment']}) for a network this site doesn't have: left alone, as it may be another MikroMan's. Remove it by hand if it's left over.`);
      continue;
    }
    const id = ownedId(i);
    if (id === null) continue;
    if (!i['master-interface']) {
      cautions.push(`${i['name']} keeps ${ssidOf(live, i)}: MikroMan doesn't remove a radio's own SSID.`);
      continue;
    }
    removeIface(i, ids.has(id) ? '' : ', no longer in the site\'s list');
  }

  // Radios going back to the SSID they had before the site took them over.
  for (const [name, rec] of restoring) {
    const r = live.interfaces.find((i) => i['name'] === name)!;
    const has = new Map(Object.entries(r));
    const back = new Map(Object.entries(rec.iface));
    const now = ssidNow(r);
    const set = new Map<string, string>();
    const unset: string[] = [];
    const ros = (v: string) => (v === 'true' ? 'yes' : v === 'false' ? 'no' : v);
    for (const k of PRIMARY_KEYS[live.pkg]) {
      const was = back.get(k) ?? null;
      const is = has.get(k) ?? null;
      if ((was ?? '') === (is ?? '')) continue;
      if (was === null && wifi && k !== 'comment') unset.push(k);
      else if (was !== null || k === 'comment') set.set(k, ros(was ?? ''));
    }
    if (set.size) {
      ifaceSteps.push({ command: `${menu}/set`, params: { '.id': r['.id'] ?? name, ...Object.fromEntries(set) },
        description: `Give ${name} its own settings back: SSID ${now} → ${rec.ssid || '(none)'}, with the security it had` });
    }
    for (const k of unset) ifaceSteps.push({ command: '/interface/wifi/unset', params: { numbers: r['.id'] ?? name, 'value-name': k }, description: `Clear ${k} on ${name}, as it was` });
    if (!wifi && rec.iface['security-profile']) profileMoves.set(name, rec.iface['security-profile']);
    const port = portOf(name);
    if (rec.port && port && port['dynamic'] !== 'true') {
      const portSet: Row = {};
      if (rec.port.pvid && rec.port.pvid !== port['pvid']) portSet['pvid'] = rec.port.pvid;
      if (rec.port.frameTypes && rec.port.frameTypes !== port['frame-types']) portSet['frame-types'] = rec.port.frameTypes;
      if (Object.keys(portSet).length) {
        portSteps.push({ command: '/interface/bridge/port/set', params: { '.id': port['.id'], ...portSet }, description: `Set ${name}'s bridge port back: ${Object.entries(portSet).map(([k, v]) => `${k} ${v}`).join(', ')}` });
        if (portSet['pvid']) changes.push({ kind: 'port.vlan', port: name, pvid: Number(portSet['pvid']), tagged: [], untagged: [] });
      }
      for (const v of rows) {
        const put = (list: string[], on: boolean) => (on ? (list.includes(name) ? list : [...list, name]) : list.filter((p) => p !== name));
        v.tagged = put(v.tagged, rec.tagged.includes(v.vlanIds));
        v.untagged = put(v.untagged, rec.untagged.includes(v.vlanIds));
      }
    }
    forget.push(name);
    changes.push({ kind: 'path-object.change', name, what: `Giving ${name} its own SSID back` });
    cautions.push(`${name} (the radio itself) stops broadcasting ${now} and goes back to ${rec.ssid || 'the SSID it had'}, with the security it had. Every device on it${clientsText(name)} drops.`
      + (rec.open ? ` ${rec.ssid || 'That SSID'} has no password: anyone in reach can join it. Set one, or turn the radio's SSID off, if you don't want that.` : ''));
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

  // Radio settings: channel width, the 2.4 GHz channel and radar channels of
  // each radio the site's SSIDs are on. They belong to the radio, not the SSID
  // (RouterOS ignores them on a virtual one), so they change every SSID on
  // it. One write per radio, so its clients drop once.
  const radioChanges: SiteWifiRadioChange[] = [];
  const radioSteps: SiteWifiStep[] = [];
  const used = new Set(cells.filter((c) => c.state !== 'blocked').map((c) => c.radio));
  const key = (wifiKey: string, legacyKey: string) => (wifi ? wifiKey : legacyKey);
  for (const radio of radios) {
    if (!used.has(radio.name) || (radio.band !== '2ghz' && radio.band !== '5ghz')) continue;
    const band = radio.band;
    const row = live.interfaces.find((i) => i['name'] === radio.name)!;
    const has = new Map(Object.entries(row));
    const set = new Map<string, string>();
    const said: string[] = [];
    const consider = (setting: SiteWifiRadioChange['setting'], rosKey: string, want: string, label: (from: string) => string, problem: string | null) => {
      const current = has.get(rosKey) ?? '';
      const entry: SiteWifiRadioChange = { radio: radio.name, band, setting, current, want, state: 'ok', note: null };
      radioChanges.push(entry);
      if (current === want) return;
      if (problem) { entry.state = 'blocked'; entry.note = problem; return; }
      entry.state = 'update';
      set.set(rosKey, want);
      said.push(label(current || (row['channel'] ? `channel profile ${row['channel']}` : 'not set')));
    };

    const w = band === '2ghz' ? radioSettings.width2ghz : radioSettings.width5ghz;
    if (w) {
      const want = widthValue(live.pkg, w);
      const can = wifi ? radioWidths(live.radios.find((r) => r['interface'] === radio.name)?.['bands']) : null;
      const problem = wifi && can && can.size > 0 && !can.has(want)
        ? `${radio.name} can't do ${w} MHz (it can do ${[...can].join(', ')}): left as it is.`
        : !wifi && w === '20/40/80/160' ? `Legacy wireless here goes up to 80 MHz: ${radio.name} left as it is.` : null;
      consider('width', key('channel.width', 'channel-width'), want, (from) => `channel width ${from} → ${want}`, problem);
    }
    if (band === '2ghz' && radioSettings.channels2ghz === 'spread') {
      const want = SPREAD_2GHZ[apIndex % SPREAD_2GHZ.length];
      const ch = String(SPREAD_2GHZ.indexOf(want) * 5 + 1);
      consider('channel', key('channel.frequency', 'frequency'), want, (from) => `channel ${from} → ${ch} (${want} MHz)`, null);
    }
    if (band === '5ghz' && radioSettings.avoidDfs) {
      // Pinned to radar channels only, skipping them all leaves it none: off the air.
      const pinned = (has.get(key('channel.frequency', 'frequency')) ?? '').match(/\d{4}/g)?.map(Number) ?? [];
      const problem = pinned.length > 0 && pinned.every(isDfs)
        ? `${radio.name} is set to radar channels only (${has.get(key('channel.frequency', 'frequency'))}): change its frequency first, or it would have none left.`
        : null;
      consider('dfs', key('channel.skip-dfs-channels', 'skip-dfs-channels'), 'all', (from) => `skip radar channels ${from} → all`, problem);
    }
    // 5.9 GHz channels, on a radio that has them (wifi package): left out
    // unless the site allows them, by a frequency list Site Wi-Fi owns. A list
    // set by hand is left alone; if it reaches 5.9 GHz, the plan says so.
    let unsetFrequency = false;
    const has59 = wifi && band === '5ghz'
      && (live.radios.find((r) => r['interface'] === radio.name)?.['5g-channels'] ?? '').split(',').some((f) => Number(f) >= UNII4_FROM);
    if (has59) {
      const freq = has.get('channel.frequency') ?? '';
      const own = freq === '' || OWN_5GHZ_FREQS.has(freq);
      if (!radioSettings.allowUnii4) {
        const want = radioSettings.avoidDfs ? FREQ_5GHZ_NO_UNII4_NO_DFS : FREQ_5GHZ_NO_UNII4;
        const reaches = (maxFrequency(freq) ?? 0) >= UNII4_FROM;
        if (own) consider('frequency', 'channel.frequency', want, (from) => `channels ${from} → ${want} (no 5.9 GHz)`, null);
        else if (reaches) {
          radioChanges.push({ radio: radio.name, band, setting: 'frequency', current: freq, want, state: 'blocked',
            note: `${radio.name} is set to ${freq} by hand, which includes the 5.9 GHz channels most devices can't use: change it on the device, or allow 5.9 GHz channels.` });
        }
      } else if (OWN_5GHZ_FREQS.has(freq)) {
        // Allowed again: the list Site Wi-Fi wrote goes, so the radio may pick any channel.
        radioChanges.push({ radio: radio.name, band, setting: 'frequency', current: freq, want: '', state: 'update', note: null });
        said.push(`channels ${freq} → any (5.9 GHz allowed)`);
        unsetFrequency = true;
      }
    }
    if (!said.length) continue;
    if (set.size) {
      radioSteps.push({
        command: `${menu}/set`,
        params: { '.id': row['.id'] ?? radio.name, ...Object.fromEntries(set) },
        description: `Set ${radio.name} (${bandLabel(band)}): ${said.filter((d) => !d.endsWith('(5.9 GHz allowed)')).join(', ')}`,
      });
    }
    if (unsetFrequency) {
      radioSteps.push({
        command: `${menu}/unset`,
        params: { numbers: row['.id'] ?? radio.name, 'value-name': 'channel.frequency' },
        description: `Let ${radio.name} (${bandLabel(band)}) pick any channel again, 5.9 GHz included`,
      });
    }
    cautions.push(`${radio.name} (${bandLabel(band)}) changes: ${said.join(', ')}. That's the radio's, so every SSID on it changes, and its clients drop for a moment and reconnect.`);
    changes.push({ kind: 'path-object.change', name: radio.name, what: `Radio settings: ${said.join(', ')}` });
  }

  // Weak-signal rules (roamSignal): an accept rule per network, for clients
  // above the signal. A client accepted by it that stays below for
  // ROAM_GRACE is disconnected; it can then join a nearer AP. A client that
  // matches no rule connects as usual, so one that can only hear this AP
  // reconnects here: never locked out. Kept at the end of the list, after
  // the AP's own rules, so they decide first for the clients they match.
  const roamRules: SiteWifiPlan['roamRules'] = [];
  const aclSteps: SiteWifiStep[] = [];
  const acl = live.accessList ?? [];
  const ownPrefix = `${SITE_WIFI_ROAM_PREFIX}${install}:`;
  const roamIdOf = (r: Row): number | null => {
    const c = r['comment'] ?? '';
    return c.startsWith(ownPrefix) && /^\d{1,9}$/.test(c.slice(ownPrefix.length)) ? Number(c.slice(ownPrefix.length)) : null;
  };
  if (!wifi && radioSettings.roamSignal !== null) cautions.push('Legacy wireless: clients with a weak signal aren\'t disconnected here.');
  if (wifi) {
    const onAir = new Set(cells.filter((c) => c.state !== 'blocked').map((c) => c.networkId));
    const wanted = radioSettings.roamSignal === null ? [] : networks.filter((n) => onAir.has(n.id));
    const ruleFor = (n: SiteWifiNetwork): Row => ({
      'ssid-regexp': ssidRegexp(n.ssid), 'signal-range': `${radioSettings.roamSignal}..120`,
      'allow-signal-out-of-range': ROAM_GRACE, action: 'accept',
    });
    const ours = acl.filter((r) => roamIdOf(r) !== null);
    const lastOther = acl.reduce((at, r, i) => (r['comment']?.startsWith(SITE_WIFI_ROAM_PREFIX) ? at : i), -1);
    // One of the AP's own rules after ours: ours go again, at the end.
    const reorder = wanted.length > 0 && ours.some((r) => acl.indexOf(r) < lastOther);
    const others = acl.filter((r) => !r['comment']?.startsWith(SITE_WIFI_ROAM_PREFIX)).length;
    for (const r of ours) {
      const id = roamIdOf(r)!;
      if (reorder || !wanted.some((n) => n.id === id)) {
        aclSteps.push({ command: '/interface/wifi/access-list/remove', params: { '.id': r['.id'] }, description: reorder && wanted.some((n) => n.id === id)
          ? 'Take out a weak-signal rule, to add it again after the AP\'s own rules'
          : `Remove the weak-signal rule ${r['ssid-regexp'] ?? ''}` });
      }
    }
    for (const n of wanted) {
      const want = ruleFor(n);
      const have = reorder ? undefined : ours.find((r) => roamIdOf(r) === n.id);
      if (!have) {
        roamRules.push({ networkId: n.id, ssid: n.ssid, state: 'add' });
        aclSteps.push({ command: '/interface/wifi/access-list/add', params: { ...want, comment: siteWifiRoamTag(install, n.id) },
          description: `Disconnect ${n.ssid} clients whose signal stays below ${radioSettings.roamSignal} dBm for ${ROAM_GRACE}` });
        continue;
      }
      const differs = Object.entries(want).some(([k, v]) => (new Map(Object.entries(have)).get(k) ?? '') !== v) || isOn(have['disabled']);
      roamRules.push({ networkId: n.id, ssid: n.ssid, state: differs ? 'update' : 'ok' });
      if (differs) {
        aclSteps.push({ command: '/interface/wifi/access-list/set', params: { '.id': have['.id'], ...want, disabled: 'no' },
          description: `Weak-signal rule for ${n.ssid}: below ${radioSettings.roamSignal} dBm` });
      }
    }
    if (roamRules.some((r) => r.state === 'add') && others > 0) {
      cautions.push(`This AP has ${others === 1 ? 'an access-list rule' : `${others} access-list rules`} of its own. MikroMan's weak-signal rules go after them, so a client one of those matches first isn't disconnected for a weak signal. Rules added by hand later go after MikroMan's; Apply puts MikroMan's back at the end.`);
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
    ...ifaceSteps, ...portSteps, ...vlanSteps, ...lateSteps.filter((s) => s.command.includes('security-profiles')), ...aclSteps, ...radioSteps];
  return { bridge, filtering, blocked: null, cells, removals, radioChanges, roamRules, primary, record, forget, needsPath, steps, cautions, change: { kind: 'batch', changes } };
}
