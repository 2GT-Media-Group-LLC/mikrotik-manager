// The settings a radio or SSID takes, as each RouterOS wireless package
// accepts them. Both editors (Radios tab, Wireless Settings) choose from here,
// so neither offers a value the device refuses (wifi audit, 2026-12-08).
//
// The wifi package (RouterOS 7, /interface/wifi) and legacy wireless
// (/interface/wireless) spell almost everything differently.

export type WifiPkg = 'wifi' | 'wireless';
export interface Choice { value: string; label: string }

/** Which package an interface row belongs to: wifi-package rows carry dotted settings. */
export function wifiPackageOf(row: Record<string, unknown> | null | undefined): WifiPkg {
  if (!row) return 'wifi';
  if (Object.keys(row).some((k) => /^(configuration|channel|security|datapath)\./.test(k))) return 'wifi';
  if ('wireless-protocol' in row || 'security-profile' in row || 'tx-power-mode' in row) return 'wireless';
  const name = String(row['default-name'] ?? row['name'] ?? '');
  return name.startsWith('wlan') ? 'wireless' : 'wifi';
}

/** The setting as configured on the interface, not what it runs at now. */
export function configured(row: Record<string, unknown> | null | undefined, pkg: WifiPkg, setting: 'band' | 'width' | 'frequency' | 'country' | 'tx-power' | 'antenna-gain' | 'installation'): string {
  if (!row) return '';
  const keys = new Map<string, [string, string]>([
    ['band', ['channel.band', 'band']], ['width', ['channel.width', 'channel-width']],
    ['frequency', ['channel.frequency', 'frequency']], ['country', ['configuration.country', 'country']],
    ['tx-power', ['configuration.tx-power', 'tx-power']], ['antenna-gain', ['configuration.antenna-gain', 'antenna-gain']],
    ['installation', ['configuration.installation', 'installation']],
  ]);
  const [wifiKey, legacyKey] = keys.get(setting)!;
  const v = new Map(Object.entries(row)).get(pkg === 'wifi' ? wifiKey : legacyKey);
  return v == null ? '' : String(v);
}

// ─── Band ────────────────────────────────────────────────────────────────────

const BANDS_WIFI: Choice[] = [
  { value: '2ghz-be', label: '2.4 GHz: 802.11be (Wi-Fi 7)' },
  { value: '2ghz-ax', label: '2.4 GHz: 802.11ax (Wi-Fi 6)' },
  { value: '2ghz-n',  label: '2.4 GHz: 802.11n (Wi-Fi 4)' },
  { value: '2ghz-g',  label: '2.4 GHz: 802.11g' },
  { value: '5ghz-be', label: '5 GHz: 802.11be (Wi-Fi 7)' },
  { value: '5ghz-ax', label: '5 GHz: 802.11ax (Wi-Fi 6)' },
  { value: '5ghz-ac', label: '5 GHz: 802.11ac (Wi-Fi 5)' },
  { value: '5ghz-an', label: '5 GHz: 802.11a/n (Wi-Fi 4)' },
  { value: '5ghz-a',  label: '5 GHz: 802.11a' },
  { value: '6ghz-be', label: '6 GHz: 802.11be (Wi-Fi 7)' },
  { value: '6ghz-ax', label: '6 GHz: 802.11ax (Wi-Fi 6E)' },
];

const BANDS_LEGACY: Choice[] = [
  { value: '2ghz-b/g/n',  label: '2.4 GHz: b/g/n' },
  { value: '2ghz-b/g',    label: '2.4 GHz: b/g' },
  { value: '2ghz-b',      label: '2.4 GHz: b only' },
  { value: '2ghz-onlyg',  label: '2.4 GHz: g only' },
  { value: '2ghz-onlyn',  label: '2.4 GHz: n only' },
  { value: '5ghz-a/n/ac', label: '5 GHz: a/n/ac' },
  { value: '5ghz-n/ac',   label: '5 GHz: n/ac' },
  { value: '5ghz-a/n',    label: '5 GHz: a/n' },
  { value: '5ghz-a',      label: '5 GHz: a only' },
  { value: '5ghz-onlyn',  label: '5 GHz: n only' },
  { value: '5ghz-onlyac', label: '5 GHz: ac only' },
];

/**
 * The radio's own capability list ("2ghz-g:20mhz,2ghz-n:20mhz,20/40mhz,...")
 * names standards, where 5 GHz Wi-Fi 4 is 5ghz-n; as a band to set it's 5ghz-an.
 */
function radioStandards(radioBands: string): Set<string> {
  const out = new Set<string>();
  for (const part of radioBands.split(',')) {
    const m = /^(\dghz-[a-z]+):/.exec(part.trim());
    if (m) out.add(m[1] === '5ghz-n' ? '5ghz-an' : m[1]);
  }
  return out;
}

const ghzOf = (band: string): string => band.slice(0, band.indexOf('ghz'));

/**
 * The bands a radio can be set to. On the wifi package, those its hardware
 * lists; on legacy wireless, those of the band it's on now (a 2.4 GHz card
 * can't go to 5). The current value is always there, so it's never shown as
 * something else.
 */
export function bandChoices(pkg: WifiPkg, current: string, radioBands?: string): Choice[] {
  let list = pkg === 'wifi' ? BANDS_WIFI : BANDS_LEGACY;
  if (pkg === 'wifi' && radioBands) {
    const can = radioStandards(radioBands);
    if (can.size) list = list.filter((b) => can.has(b.value));
  } else if (pkg === 'wireless' && current) {
    list = list.filter((b) => ghzOf(b.value) === ghzOf(current));
  }
  return withCurrent(list, current, 'Not set (the radio’s newest standard)');
}

// ─── Channel width ───────────────────────────────────────────────────────────

/** Widths, simplest first. "Up to" because narrower devices still connect at their own width. */
const WIDTHS_WIFI: (Choice & { ghz: string[] })[] = [
  { value: '20mhz',           label: '20 MHz', ghz: ['2', '5', '6'] },
  { value: '20/40mhz',        label: 'Up to 40 MHz', ghz: ['2', '5', '6'] },
  { value: '20/40mhz-Ce',     label: 'Up to 40 MHz, extra channel above (Ce)', ghz: ['2', '5'] },
  { value: '20/40mhz-eC',     label: 'Up to 40 MHz, extra channel below (eC)', ghz: ['2', '5'] },
  { value: '20/40/80mhz',     label: 'Up to 80 MHz', ghz: ['5', '6'] },
  { value: '20/40/80/160mhz', label: 'Up to 160 MHz', ghz: ['5', '6'] },
  { value: '20/40/80+80mhz',  label: 'Up to 160 MHz as 80+80 (rarely supported)', ghz: ['5'] },
  { value: '20/40/80/160/320mhz', label: 'Up to 320 MHz', ghz: ['6'] },
];

const WIDTHS_LEGACY: (Choice & { ghz: string[] })[] = [
  { value: '20mhz',            label: '20 MHz', ghz: ['2', '5'] },
  { value: '20/40mhz-XX',      label: 'Up to 40 MHz (the radio picks the side)', ghz: ['2', '5'] },
  { value: '20/40mhz-Ce',      label: 'Up to 40 MHz, extra channel above (Ce)', ghz: ['2', '5'] },
  { value: '20/40mhz-eC',      label: 'Up to 40 MHz, extra channel below (eC)', ghz: ['2', '5'] },
  { value: '20/40/80mhz-XXXX', label: 'Up to 80 MHz (the radio picks the place)', ghz: ['5'] },
  { value: '20/40/80mhz-Ceee', label: 'Up to 80 MHz, main channel lowest (Ceee)', ghz: ['5'] },
  { value: '20/40/80mhz-eCee', label: 'Up to 80 MHz, main channel 2nd (eCee)', ghz: ['5'] },
  { value: '20/40/80mhz-eeCe', label: 'Up to 80 MHz, main channel 3rd (eeCe)', ghz: ['5'] },
  { value: '20/40/80mhz-eeeC', label: 'Up to 80 MHz, main channel highest (eeeC)', ghz: ['5'] },
  { value: '20/40/80/160mhz-XXXXXXXX', label: 'Up to 160 MHz (the radio picks the place)', ghz: ['5'] },
  { value: '10mhz',            label: '10 MHz (narrow, for links)', ghz: ['2', '5'] },
  { value: '5mhz',             label: '5 MHz (narrow, for links)', ghz: ['2', '5'] },
];

/** The widths a radio on `band` can take; the wifi package's, filtered by what its hardware lists. */
export function widthChoices(pkg: WifiPkg, band: string, current: string, radioBands?: string): Choice[] {
  const ghz = band ? ghzOf(band) : radioBands ? ghzOf(radioBands) : '';
  let list: Choice[] = (pkg === 'wifi' ? WIDTHS_WIFI : WIDTHS_LEGACY).filter((w) => !ghz || w.ghz.includes(ghz));
  if (pkg === 'wifi' && radioBands) {
    const can = new Set(radioBands.split(',').map((p) => p.trim().replace(/^[^:]*:/, '')).filter((w) => w.endsWith('mhz')));
    // Ce/eC are 20/40 with a side chosen: there when 20/40 is.
    if (can.size) list = list.filter((w) => can.has(w.value.replace(/-(Ce|eC)$/, '')));
  }
  return withCurrent(list, current, 'Not set (the widest the radio can)');
}

// ─── Mode, power, installation ───────────────────────────────────────────────

export function modeChoices(pkg: WifiPkg, current: string): Choice[] {
  const list = pkg === 'wifi'
    ? [
      { value: 'ap', label: 'AP (access point)' },
      { value: 'station', label: 'Station (client)' },
      { value: 'station-bridge', label: 'Station bridge' },
      { value: 'station-pseudobridge', label: 'Station pseudobridge' },
    ]
    : [
      { value: 'ap-bridge', label: 'AP bridge (access point)' },
      { value: 'bridge', label: 'Bridge (one client)' },
      { value: 'station', label: 'Station (client)' },
      { value: 'station-bridge', label: 'Station bridge' },
      { value: 'station-pseudobridge', label: 'Station pseudobridge' },
      { value: 'station-wds', label: 'Station WDS' },
      { value: 'wds-slave', label: 'WDS slave' },
    ];
  return withCurrent(list, current, '');
}

/** Legacy wireless only: the wifi package has just a tx-power limit. */
export const TX_POWER_MODES: Choice[] = [
  { value: 'default', label: 'Default (the card’s own table)' },
  { value: 'card-rates', label: 'Card rates (TX power applied per rate)' },
  { value: 'all-rates-fixed', label: 'All rates fixed (TX power for every rate)' },
  { value: 'manual-table', label: 'Manual table' },
];

export function installationChoices(pkg: WifiPkg): Choice[] {
  const list = [{ value: 'indoor', label: 'Indoor' }, { value: 'outdoor', label: 'Outdoor' }];
  return pkg === 'wifi' ? list : [...list, { value: 'any', label: 'Any' }];
}

/** How each package spells a country, as a hint. */
export const countryHint = (pkg: WifiPkg): string => (pkg === 'wifi' ? 'United States' : 'united states');

/**
 * The authentication types the SSID form offers. EAP needs a RADIUS server,
 * which the form has no place for, so EAP types are only listed when the SSID
 * already has one (and so keeps it).
 */
export function authTypeChoices(pkg: WifiPkg, selected: string[]): string[] {
  const psk = pkg === 'wifi' ? ['wpa-psk', 'wpa2-psk', 'wpa3-psk'] : ['wpa-psk', 'wpa2-psk'];
  const eap = selected.filter((t) => /eap/.test(t));
  return [...psk, ...eap];
}

function withCurrent(list: Choice[], current: string, emptyLabel: string): Choice[] {
  if (!current) return emptyLabel ? [{ value: '', label: emptyLabel }, ...list] : list;
  return list.some((c) => c.value === current) ? list : [{ value: current, label: `${current} (as set now)` }, ...list];
}
