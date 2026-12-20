/**
 * Config Health for access points (wifi package): settings RouterOS accepts
 * that keep clients off the air without a word in the log.
 *
 * Found on Rich's network, 2026-12-19: older TP-Link plugs never tried to join
 * an SSID with 802.11r on, a smart strip never tried one offering WPA (v1)
 * without TKIP, and two APs that picked a 5.9 GHz channel had no 5 GHz
 * clients for hours. Each fixed itself within seconds of the change. RouterOS
 * logs only joins that get going, so none of them showed up anywhere.
 *
 * Pure over what the device reports, so the rules are tested on fixtures.
 */
import type { ConfigFinding } from '../services/changeGuard/configHealth';

type Row = Record<string, string>;

export interface WifiSnapshot {
  /** /interface/wifi/print detail. */
  interfaces: Row[];
  /** /interface/wifi/monitor once, by radio (master interface) name. */
  monitors: Record<string, Row>;
  /** This device runs a wifi CAPsMAN controller, or is a CAP of one. */
  capsman: boolean;
}

/** The first 5.9 GHz (UNII-4) channel, 169. */
export const UNII4_FROM = 5845;
/** What the fix sets: every 5 GHz channel below 5.9 GHz. Radar channels stay as skip-dfs-channels has them. */
export const FREQ_NO_UNII4 = '5180-5825';

const DOCS = 'https://2gt-media-group-llc.github.io/mikrotik-manager/1.2/change-guard/#wi-fi-checks';
const isOn = (v: string | undefined): boolean => v === 'true' || v === 'yes';
const list = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Authentication types that are WPA (v1). */
const WPA1 = new Set(['wpa-psk', 'wpa-eap']);
/** What's left once WPA (v1) goes; WPA2 when nothing would be. */
export function withoutWpa1(types: string[]): string[] {
  const rest = types.filter((t) => !WPA1.has(t));
  if (rest.length) return rest;
  return types.includes('wpa-eap') ? ['wpa2-eap'] : ['wpa2-psk'];
}

/** The frequency in MHz a monitor's channel starts with ("5885/ax/eeeC" → 5885), or null. */
export function channelMhz(channel: string | undefined): number | null {
  const m = /^(\d{4})/.exec(channel ?? '');
  return m ? Number(m[1]) : null;
}

const label = (r: Row): string => {
  const ssid = r['configuration.ssid'];
  return ssid ? `${r['name']} (${ssid})` : r['name'];
};

export function wifiFindings(w: WifiSnapshot | null | undefined): ConfigFinding[] {
  if (!w) return [];
  const out: ConfigFinding[] = [];
  // Only SSIDs set up on the device itself: an interface a CAPsMAN controller
  // provisions has no local SSID (capsman.ts isCapsmanManaged), and a local
  // change to it would be undone at the next provisioning.
  const local = w.interfaces.filter((r) => !isOn(r['disabled']) && !!r['configuration.ssid']);

  if (!w.capsman) {
    for (const r of local.filter((x) => isOn(x['security.ft']))) {
      out.push({
        rule: 'wifi-ft-no-controller',
        fingerprint: `wifi-ft-no-controller:${r['name']}`,
        severity: 'warning',
        title: `Fast roaming (802.11r) is on without a controller: ${label(r)}`,
        detail: 'Without CAPsMAN, RouterOS uses 802.11r only between this AP\u2019s own radios, never to hand a client to '
          + 'another AP. The AP still announces it, though, and some older devices (smart plugs, cameras, printers) '
          + 'see that and never try to join, so they look offline with nothing in the log.',
        remediation: 'Turn fast roaming off; clients on this SSID reconnect for a moment, and still move between APs '
          + 'as they do now. If you need 802.11r, run the APs from CAPsMAN, where it does work.',
        docUrl: DOCS,
        objects: [r['name'], r['configuration.ssid'] ?? ''],
      });
    }
  }

  for (const r of local) {
    const types = list(r['security.authentication-types']);
    if (!types.some((t) => WPA1.has(t))) continue;
    const tkip = list(r['security.encryption']).includes('tkip');
    if (tkip) {
      out.push({
        rule: 'wifi-wpa1-tkip',
        fingerprint: `wifi-wpa1-tkip:${r['name']}`,
        severity: 'info',
        title: `WPA (v1) with TKIP is on: ${label(r)}`,
        detail: 'This SSID still lets in WPA devices with TKIP, which has been broken for years. It\u2019s usually '
          + 'there for one old device; everything else connects with WPA2.',
        remediation: 'If nothing needs it any more, take WPA and TKIP off and keep WPA2.',
        docUrl: DOCS,
        objects: [r['name'], r['configuration.ssid'] ?? ''],
      });
      continue;
    }
    out.push({
      rule: 'wifi-wpa1-no-tkip',
      fingerprint: `wifi-wpa1-no-tkip:${r['name']}`,
      severity: 'warning',
      title: `WPA (v1) is offered without TKIP: ${label(r)}`,
      detail: 'WPA devices need TKIP, which this SSID doesn\u2019t offer (RouterOS uses only CCMP unless told), so it '
        + 'lets in no extra devices. Offering WPA next to WPA2 does make some older devices skip the network '
        + 'without trying, so they look offline with nothing in the log.',
      remediation: `Offer ${withoutWpa1(types).join(', ')} only; clients on this SSID reconnect for a moment.`,
      docUrl: DOCS,
      objects: [r['name'], r['configuration.ssid'] ?? '', withoutWpa1(types).join(',')],
    });
  }

  for (const r of local.filter((x) => x['master'] === 'true')) {
    const mhz = channelMhz(w.monitors[r['name']]?.['channel']);
    if (mhz === null || mhz < UNII4_FROM || mhz > 5925) continue;
    const pinned = r['channel.frequency'] ?? '';
    const peers = Number(w.monitors[r['name']]?.['registered-peers'] ?? NaN);
    const seen = Number.isFinite(peers) ? ` It has ${peers} client${peers === 1 ? '' : 's'} on 5 GHz right now.` : '';
    out.push({
      rule: pinned ? 'wifi-unii4-pinned' : 'wifi-unii4-channel',
      fingerprint: `wifi-unii4:${r['name']}`,
      severity: 'warning',
      title: `5 GHz is on a 5.9 GHz channel (${mhz} MHz): ${label(r)}`,
      detail: 'Channels 169 to 177 are new, and most phones and laptops can\u2019t use them, so they stay on 2.4 GHz. '
        + 'A radio choosing its own channel often lands here because it looks empty, especially with radar '
        + `channels skipped.${seen}`,
      remediation: pinned
        ? `Its channels are set by hand (${pinned}): take the 5.9 GHz ones (5845 MHz and up) out of that list.`
        : `Keep it below 5.9 GHz: frequency ${FREQ_NO_UNII4}. The radio restarts on a new channel, so every SSID on it `
          + 'drops for a moment. Radar channels stay skipped or not, as they are now.',
      docUrl: DOCS,
      objects: [r['name'], String(mhz)],
    });
  }
  return out;
}
