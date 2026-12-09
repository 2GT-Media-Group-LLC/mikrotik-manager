/**
 * Translating the manager's wireless-style keys to the wifi package's
 * dot-notation (outside review C6).
 *
 * Country, tx-power, antenna gain, installation and the cipher settings used
 * to be dropped for the wifi package while the change was reported as a
 * success, so a regulatory or power change did nothing. They are mapped now,
 * and what has no wifi-package equivalent is refused, not dropped.
 */
import { routerosCountry } from '../../utils/capsmanSetup';

const FIELD_MAP: Record<string, string> = {
  'ssid':                   'configuration.ssid',
  'mode':                   'configuration.mode',
  'country':                'configuration.country',
  'tx-power':               'configuration.tx-power',
  'antenna-gain':           'configuration.antenna-gain',
  'installation':           'configuration.installation',
  'band':                   'channel.band',
  'frequency':              'channel.frequency',
  'channel-width':          'channel.width',
  'passphrase':             'security.passphrase',
  'wpa2-pre-shared-key':    'security.passphrase',
  'wpa-pre-shared-key':     'security.passphrase',
  'authentication-types':   'security.authentication-types',
  'encryption':             'security.encryption',
  'unicast-ciphers':        'security.encryption',
  'group-ciphers':          'security.group-encryption',
  'management-protection':  'security.management-protection',
  'security-profile':       'security',   // old pkg "security-profile" → new pkg "security"
  'disabled':               'disabled',
  'master-interface':       'master-interface',
  'name':                   'name',
};

/** Legacy cipher names → wifi package names. */
const CIPHERS: Record<string, string> = { 'aes-ccm': 'ccmp', 'tkip': 'tkip' };

function mapCiphers(key: string, value: string): string {
  return value.split(',').map((c) => c.trim()).filter(Boolean).map((c) => {
    const mapped = CIPHERS[c];
    if (!mapped) throw new Error(`${key}=${c} has no equivalent on the wifi package.`);
    return mapped;
  }).join(',');
}

/** RouterOS property names only ("tx-power", "security.passphrase"). */
const PROPERTY = /^[a-z][a-z0-9.-]*$/;

export function translateToWifiParams(params: Record<string, string>): Record<string, string> {
  // Built as entries, never by writing request-supplied keys onto an object
  // (CodeQL #109), and only for names shaped like RouterOS properties.
  const out: [string, string][] = [];
  // Virtual APs (master-interface set) inherit mode from their master — RouterOS rejects
  // configuration.mode if it is sent explicitly for a virtual interface.
  const isVirtualAp = !!params['master-interface'];
  for (const [k, raw] of Object.entries(params)) {
    if (k === 'mode' && isVirtualAp) continue;
    if (k === 'tx-power-mode') {
      // The wifi package has only a tx-power limit; "default" is what it does anyway.
      if (raw === 'default') continue;
      throw new Error(`tx-power-mode=${raw} isn't available on the wifi package. Set tx-power (a limit in dBm) instead.`);
    }
    // Both keys carry the same passphrase; the WPA2 one wins if they differ.
    if (k === 'wpa-pre-shared-key' && params['wpa2-pre-shared-key'] !== undefined) continue;
    const v = k === 'unicast-ciphers' || k === 'group-ciphers' ? mapCiphers(k, raw) : raw;
    const key = new Map(Object.entries(FIELD_MAP)).get(k) ?? k;
    if (!PROPERTY.test(key)) throw new Error(`"${k}" isn't a wireless setting.`);
    out.push([key, v]);
  }
  return Object.fromEntries(out);
}

/** Settings a radio owns: on a virtual SSID RouterOS takes them and ignores them. */
const RADIO_ONLY = new Set(['band', 'frequency', 'channel-width']);

/**
 * Country names as each package spells them: the wifi package wants
 * "United States", legacy wireless "united states". Either is accepted here.
 */
export function countryFor(pkg: 'wifi' | 'wireless', raw: string): string {
  return routerosCountry(raw, pkg === 'wifi' ? 'wifi' : 'legacy');
}

/**
 * A change to a wifi-package interface: what to set, and what to unset. An
 * empty value, or a frequency of "auto", means "not set" (the radio chooses):
 * the wifi package has no "auto" value, so those are unset instead.
 * Band, frequency and width aren't sent for a virtual SSID.
 */
export function wifiInterfaceChange(params: Record<string, string>, virtual: boolean): { set: Record<string, string>; unset: string[] } {
  const keep: [string, string][] = [];
  const clear: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (virtual && RADIO_ONLY.has(k)) continue;
    if (k === 'installation' && v === 'any') {
      throw new Error('The wifi package has no "any" installation: choose indoor or outdoor.');
    }
    if (k === 'country' && v) { keep.push([k, countryFor('wifi', v)]); continue; }
    if ((v === '' || (k === 'frequency' && v === 'auto')) && k !== 'ssid' && k !== 'passphrase') { clear.push(k); continue; }
    keep.push([k, v]);
  }
  const set = translateToWifiParams(Object.fromEntries(keep));
  const unset = Object.keys(translateToWifiParams(Object.fromEntries(clear.map((k) => [k, 'x']))));
  return { set, unset };
}

/**
 * A change to a legacy wireless interface: the country in lower case, a
 * cleared frequency as "auto", and nothing a virtual SSID would ignore.
 */
export function legacyInterfaceChange(params: Record<string, string>, virtual: boolean): Record<string, string> {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(params)) {
    if (virtual && RADIO_ONLY.has(k)) continue;
    if (k === 'country' && v) { out.push([k, countryFor('wireless', v)]); continue; }
    if (k === 'frequency' && v === '') { out.push([k, 'auto']); continue; }
    out.push([k, v]);
  }
  return Object.fromEntries(out);
}

/**
 * Why a radio can't take this band or width, from its own capability list
 * (/interface/wifi/radio "bands": "2ghz-g:20mhz,2ghz-n:20mhz,20/40mhz,..."),
 * or null. A width the radio doesn't list for its band stops it with "no
 * available channels": 20/40/80 MHz on a 2.4 GHz radio took AP4's 2.4 GHz
 * SSIDs off the air (2026-12-08).
 */
export function radioRefuses(radioBands: string, band: string, width: string | undefined): string | null {
  const byBand = new Map<string, Set<string>>();
  let at = '';
  for (const part of radioBands.split(',').map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\dghz-[a-z]+):(.*)$/.exec(part);
    if (m) { at = m[1] === '5ghz-n' ? '5ghz-an' : m[1]; byBand.set(at, new Set([m[2]])); } else if (at) byBand.get(at)!.add(part);
  }
  if (byBand.size === 0) return null;
  if (band && !byBand.has(band)) return `This radio can't do ${band}: it can do ${[...byBand.keys()].join(', ')}.`;
  if (!width) return null;
  const w = width.replace(/-(Ce|eC)$/, '');
  const widths = band ? byBand.get(band)! : new Set([...byBand.values()].flatMap((x) => [...x]));
  if (!widths.has(w)) return `This radio can't use ${width}${band ? ` on ${band}` : ''}: it can do ${[...widths].join(', ')}.`;
  return null;
}
