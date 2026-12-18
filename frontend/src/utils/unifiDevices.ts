/**
 * UniFi devices (1.2) among the Devices page's collections, like SNMP
 * devices (#607): which collection each role belongs to and the filters the
 * page applies.
 */
import type { UnifiDeviceView } from '../services/api';
import { ROLE_TYPE, type SnmpFilter } from './snmpDevices';

/** The UniFi devices a Devices view shows, by name. */
export function filterUnifi(list: UnifiDeviceView[], f: SnmpFilter): UnifiDeviceView[] {
  if (f.mikrotikOnly) return [];
  const q = f.search.trim().toLowerCase();
  return list.filter((d) => {
    if (f.type && ROLE_TYPE[d.role] !== f.type) return false;
    if (f.status === 'online' && !d.online) return false;
    if (f.status === 'offline' && d.online) return false;
    if (f.status === 'updates' && !d.firmware_updatable) return false;
    if (q && ![d.name, d.ip, d.mac, d.model, d.site_name, d.console_name].some((v) => v && v.toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** The console's word for a device's state, as a sentence starts it. */
export function stateLabel(state: string): string {
  const s = state.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A port's speed: "2.5 Gb/s", "100 Mb/s". */
export function speedLabel(mbps: number | null | undefined): string {
  if (!mbps) return '—';
  return mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gb/s` : `${mbps} Mb/s`;
}

/** A bit rate: "21.4 Mb/s". */
export function rateLabel(bps: number | null | undefined): string {
  if (bps == null) return '—';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(1)} Gb/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mb/s`;
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(0)} kb/s`;
  return `${bps} b/s`;
}

/** "2.4 GHz", "6 GHz". */
export const bandLabel = (ghz: number) => `${ghz} GHz`;

/** The console's security word, readable: WPA2_WPA3_PERSONAL → "WPA2/WPA3 Personal". */
export function securityLabel(s: string | null): string {
  if (!s) return '—';
  if (s === 'OPEN') return 'Open';
  return s.split('_').map((w) => (/^WPA\d?$/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase())).join(' ')
    .replace(/(WPA\d) (WPA\d)/, '$1/$2');
}

/** SNMP sources the UniFi devices are, so the SNMP group doesn't list them twice. */
export const mergedSnmpIds = (list: UnifiDeviceView[]) => new Set(list.map((d) => d.snmp_source_id).filter((x): x is number => x != null));
