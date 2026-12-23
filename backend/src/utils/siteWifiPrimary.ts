/**
 * Site Wi-Fi on a radio's own SSID (#705).
 *
 * Site Wi-Fi adds the site's SSIDs next to the one a radio already has, so a
 * factory-default SSID stayed on the air. With a network chosen for a band,
 * that network goes on the radio itself instead, replacing the SSID there. What
 * the radio had is recorded first, and put back when the choice is taken away.
 *
 * The radio's comment (the Site Wi-Fi tag) is what says it is taken over. A
 * record for a radio without our tag is stale (Change Guard put the takeover
 * back, or somebody set the radio up by hand since) and is never written back.
 */
type Row = Record<string, string>;
export type SiteWifiPkg = 'wifi' | 'wireless';

/** What a radio had before the takeover. Holds its password: stored encrypted, never logged or returned. */
export interface SiteWifiOriginal {
  pkg: SiteWifiPkg;
  /** The SSID it broadcast, a configuration profile's included; for showing. */
  ssid: string;
  /** Anyone could join it. */
  open: boolean;
  /** The settings the takeover may change; null: not set on the interface. */
  iface: Record<string, string | null>;
  /** Its bridge port; null for a dynamic one, which the takeover doesn't change. */
  port: { pvid: string | null; frameTypes: string | null } | null;
  /** The static bridge VLAN rows (by vlan-ids) that listed it. */
  tagged: string[];
  untagged: string[];
}

/** Everything a takeover may write on the radio, per package. */
export const PRIMARY_KEYS: Record<SiteWifiPkg, string[]> = {
  // In the order they are taken off again: the password last, so the radio is
  // never open for a moment on the way back to a security profile.
  wifi: ['configuration.ssid', 'configuration.hide-ssid', 'datapath.vlan-id', 'steering.2g-probe-delay',
    'security.ft', 'security.ft-over-ds', 'security.encryption', 'security.group-encryption',
    'security.authentication-types', 'security.passphrase', 'comment'],
  wireless: ['ssid', 'hide-ssid', 'security-profile', 'vlan-mode', 'vlan-id', 'comment'],
};

/** Read back from storage; null when it isn't a record this version understands. */
export function parseOriginal(json: string): SiteWifiOriginal | null {
  try {
    const o = JSON.parse(json) as Partial<SiteWifiOriginal> | null;
    const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
    if (!o || (o.pkg !== 'wifi' && o.pkg !== 'wireless') || typeof o.ssid !== 'string' || !o.iface || typeof o.iface !== 'object') return null;
    if (!strings(o.tagged) || !strings(o.untagged)) return null;
    return { pkg: o.pkg, ssid: o.ssid, open: o.open === true, iface: o.iface, port: o.port ?? null, tagged: o.tagged, untagged: o.untagged };
  } catch {
    return null;
  }
}

/** Profiles a wifi-package interface can take settings from. */
export interface WifiProfiles { configurations: Row[]; datapaths: Row[]; securities: Row[] }

/**
 * A wifi-package setting as it applies: the interface's own, else its named
 * profile's, else its configuration profile's (or the one that names).
 */
export function wifiSetting(row: Row, key: string, profiles: WifiProfiles): string {
  const has = new Map(Object.entries(row));
  const own = has.get(key);
  if (own !== undefined) return own;
  const dot = key.indexOf('.');
  const group = key.slice(0, dot);
  const name = key.slice(dot + 1);
  const cfg = new Map(Object.entries(profiles.configurations.find((p) => p['name'] === row['configuration']) ?? {}));
  if (group === 'configuration') return cfg.get(name) ?? '';
  const list = group === 'datapath' ? profiles.datapaths : group === 'security' ? profiles.securities : [];
  const from = (profile: string | undefined) => (profile ? new Map(Object.entries(list.find((p) => p['name'] === profile) ?? {})).get(name) : undefined);
  return from(has.get(group)) ?? cfg.get(key) ?? from(cfg.get(group)) ?? '';
}
