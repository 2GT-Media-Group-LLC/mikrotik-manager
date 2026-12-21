// Which device exported a flow, and which client (and site) an address belongs
// to. Kept pure so it can be tested without a socket or a database.
//
// Outside review P2-23 / J4: clients used to be matched by IP across the whole
// fleet, newest row wins, so with two customers both on 192.168.88.0/24 one
// customer's traffic was booked to the other's client. Now a flow is matched
// within the site of the device that exported it. Only when the exporter can't
// be identified (NAT between the routers and the collector) is the fleet
// searched, and then only an address that exists in exactly one site counts.

import { isIPv6 } from 'net';
import { BOOT_DRIFT_MS } from '../../utils/bootTime';
import { isVpnKey } from '../../utils/vpnClients';

export interface ExporterInfo {
  deviceId: number;
  deviceName: string;
  siteId: number | null;
}

export interface DeviceRow {
  id: number;
  name: string;
  site_id: number | null;
  ip_address: string;
  ip_addresses_jsonb: { address: string }[] | null;
  /** When the device last booted, from its polled uptime. */
  boot_at?: Date | string | null;
  /** Session log turned on for this device. */
  netflow_sessions?: boolean | null;
}

export interface ClientRow {
  site_id: number | null;
  ip_address: string;
  mac_address: string;
}

export const AMBIGUOUS = 'ambiguous' as const;

export interface AttributionMaps {
  /** Exporter by source address; AMBIGUOUS when devices in different sites share it. */
  exporterByIp: Map<string, ExporterInfo | typeof AMBIGUOUS>;
  /** Per site (key: site id, 0 for none): client address → MAC. */
  clientBySite: Map<number, Map<string, string>>;
  /** Fleet-wide: client address → its one site and MAC, or AMBIGUOUS. */
  clientAnySite: Map<string, { siteId: number | null; mac: string } | typeof AMBIGUOUS>;
  /** The only site with devices, if there is exactly one. */
  soleSite: number | null;
  /** Devices by boot time, to tell apart exporters that share a source address. */
  bootTimes: Array<{ bootMs: number; exporter: ExporterInfo }>;
  /** Devices with the session log turned on. */
  sessionDevices: Set<number>;
  /** Managed devices' own addresses, per site (key: site id, 0 for none). */
  deviceIpsBySite: Map<number, Set<string>>;
  /** Managed devices' own addresses, fleet-wide. */
  allDeviceIps: Set<string>;
}

const siteKey = (siteId: number | null): number => siteId ?? 0;

/**
 * One spelling per address, so a datagram's source matches the address a
 * device was saved with (#233). On the dual-stack socket an IPv4 sender
 * arrives as ::ffff:a.b.c.d; that becomes a.b.c.d. IPv6 is lowercased and
 * compressed the standard way (RFC 5952, via the URL parser), so a device
 * saved as 2001:DB8:0::1 matches packets from 2001:db8::1. Anything else,
 * including a zoned link-local address, is returned trimmed and lowercased.
 */
export function canonicalIp(raw: string): string {
  const ip = (raw || '').trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return mapped[1];
  if (!isIPv6(ip)) return ip;
  try {
    return new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return ip;
  }
}

export function deviceAddresses(d: Pick<DeviceRow, 'ip_address' | 'ip_addresses_jsonb'>): string[] {
  const out = [canonicalIp(d.ip_address)];
  for (const entry of d.ip_addresses_jsonb || []) {
    const ip = (entry.address || '').split('/')[0];
    if (ip) out.push(canonicalIp(ip));
  }
  return out;
}

/**
 * Build the lookup maps. `clients` must be ordered newest first within each
 * (site, address), so the first row seen for a pair is the current holder.
 */
export function buildAttributionMaps(devices: DeviceRow[], clients: ClientRow[]): AttributionMaps {
  const exporterByIp = new Map<string, ExporterInfo | typeof AMBIGUOUS>();
  const deviceIpsBySite = new Map<number, Set<string>>();
  const allDeviceIps = new Set<string>();
  const sites = new Set<number | null>();

  for (const d of [...devices].sort((a, b) => a.id - b.id)) {
    sites.add(d.site_id);
    let own = deviceIpsBySite.get(siteKey(d.site_id));
    if (!own) { own = new Set(); deviceIpsBySite.set(siteKey(d.site_id), own); }
    for (const ip of deviceAddresses(d)) {
      own.add(ip);
      allDeviceIps.add(ip);
      const seen = exporterByIp.get(ip);
      if (seen === undefined) {
        exporterByIp.set(ip, { deviceId: d.id, deviceName: d.name, siteId: d.site_id });
      } else if (seen !== AMBIGUOUS && seen.siteId !== d.site_id) {
        // The same address on devices in two sites (192.168.88.1 is the
        // RouterOS default): the source alone can't say which site it is.
        exporterByIp.set(ip, AMBIGUOUS);
      }
      // Same site: the lowest id keeps it. The site, which is what matters
      // for attribution, is the same either way.
    }
  }

  const clientBySite = new Map<number, Map<string, string>>();
  const clientAnySite = new Map<string, { siteId: number | null; mac: string } | typeof AMBIGUOUS>();
  for (const c of clients) {
    if (!c.ip_address) continue;
    const key = siteKey(c.site_id);
    // A device's own addresses are not client endpoints we can bill to a MAC.
    // Except a PPPoE or VPN session's: a managed CPE dialling in holds its
    // subscriber's address on its own pppoe-out, and everyone behind it is
    // NATed to it, so that address is the subscriber (Discussion #507).
    const session = isVpnKey(c.mac_address);
    if (!session && deviceIpsBySite.get(key)?.has(c.ip_address)) continue;
    let map = clientBySite.get(key);
    if (!map) { map = new Map(); clientBySite.set(key, map); }
    if (map.has(c.ip_address)) continue; // an older holder of the address in this site
    const mac = c.mac_address.toLowerCase();
    map.set(c.ip_address, mac);

    if (!session && allDeviceIps.has(c.ip_address)) continue;
    const any = clientAnySite.get(c.ip_address);
    if (any === undefined) clientAnySite.set(c.ip_address, { siteId: c.site_id, mac });
    else if (any !== AMBIGUOUS && any.siteId !== c.site_id) clientAnySite.set(c.ip_address, AMBIGUOUS);
  }

  const soleSite = sites.size === 1 ? [...sites][0] : null;
  const bootTimes: AttributionMaps['bootTimes'] = [];
  const sessionDevices = new Set<number>();
  for (const d of devices) {
    if (d.netflow_sessions) sessionDevices.add(d.id);
    const bootMs = d.boot_at ? new Date(d.boot_at).getTime() : NaN;
    if (Number.isFinite(bootMs)) bootTimes.push({ bootMs, exporter: { deviceId: d.id, deviceName: d.name, siteId: d.site_id } });
  }
  return { exporterByIp, clientBySite, clientAnySite, soleSite, bootTimes, sessionDevices, deviceIpsBySite, allDeviceIps };
}

/**
 * How far a NetFlow header's boot time may be from the polled one: the poller
 * keeps a boot time until it drifts by more than this (utils/bootTime).
 */
export const BOOT_MATCH_MS = BOOT_DRIFT_MS;
const UPTIME_WRAP = 2 ** 32;

/**
 * The device that sent a NetFlow packet, from when its header says it booted
 * (v9: export time less uptime; IPFIX: systemInitTimeMilliseconds), when the
 * source address can't say: NAT between the routers and the collector gives
 * every router the same source. Polling records when each device booted, to
 * a second or two. Only a single device within BOOT_MATCH_MS counts; two that
 * booted together (a power cut) stay unidentified. A v9 uptime is 32-bit
 * milliseconds and wraps every 49.7 days, so the comparison is made modulo
 * the wrap.
 */
export function exporterByBoot(maps: AttributionMaps, bootMs: number): ExporterInfo | null {
  let found: ExporterInfo | null = null;
  for (const b of maps.bootTimes) {
    const diff = (((bootMs - b.bootMs) % UPTIME_WRAP) + UPTIME_WRAP) % UPTIME_WRAP;
    if (Math.min(diff, UPTIME_WRAP - diff) > BOOT_MATCH_MS) continue;
    if (found) return null;
    found = b.exporter;
  }
  return found;
}

export interface ClientMatch {
  mac?: string;
  siteId: number | null;
}

/**
 * The client behind `ip` for a flow from `exporter` (null when the exporter
 * couldn't be identified to one site). Unmatched addresses keep the
 * exporter's site, so a site's "unknown" traffic stays in that site.
 */
export function matchClient(maps: AttributionMaps, exporter: ExporterInfo | null, ip: string): ClientMatch {
  if (exporter) {
    const mac = maps.clientBySite.get(siteKey(exporter.siteId))?.get(ip);
    return { mac, siteId: exporter.siteId };
  }
  const any = maps.clientAnySite.get(ip);
  if (any && any !== AMBIGUOUS) return { mac: any.mac, siteId: any.siteId };
  return { siteId: maps.soleSite };
}

/**
 * Whether `ip` is one of a managed device's own addresses: in the exporter's
 * site, or anywhere in the fleet when the exporter couldn't be identified.
 */
export function isDeviceAddress(maps: AttributionMaps, exporter: ExporterInfo | null, ip: string): boolean {
  if (exporter) return maps.deviceIpsBySite.get(siteKey(exporter.siteId))?.has(ip) ?? false;
  return maps.allDeviceIps.has(ip);
}

/**
 * Whether `ip` is the exporting device's own address. Its traffic with the
 * internet is the router's own even when the address is also a PPPoE or VPN
 * subscriber's at a concentrator in the same site (Discussion #486, #507).
 */
export function isExporterAddress(maps: AttributionMaps, exporter: ExporterInfo | null, ip: string): boolean {
  if (!exporter) return false;
  const own = maps.exporterByIp.get(ip);
  return own !== undefined && own !== AMBIGUOUS && own.deviceId === exporter.deviceId;
}

/**
 * The destination to attribute a flow by (#345). RouterOS records a download
 * where it enters the WAN, before NAT is reversed, so its destination is the
 * router's WAN address and the LAN client is only in the post-NAT
 * destination. Inbound port forwards look the same. Used whenever the
 * post-NAT destination is local: the WAN address can be private too, behind
 * an ISP modem or CGNAT, and then every download was left on the router's own
 * address, as "Unattributed (local)" (Discussion #486). A public post-NAT
 * destination is left alone.
 */
export function attributionDestination(flow: { dstAddr: string; natDstAddr?: string }): string {
  if (flow.natDstAddr && isLocalAddress(flow.natDstAddr)) return flow.natDstAddr;
  return flow.dstAddr;
}

/**
 * The destination port that goes with attributionDestination: the post-NAT
 * one wherever the post-NAT address is used, so a gateway that rewrote the
 * port on the way in still gives the client's own port (#671).
 */
export function attributionDestinationPort(flow: { dstAddr: string; dstPort: number; natDstAddr?: string; natDstPort?: number }): number {
  if (flow.natDstPort !== undefined && attributionDestination(flow) !== flow.dstAddr) return flow.natDstPort;
  return flow.dstPort;
}

/** Private, link-local, CGNAT, loopback or ULA: where a NAT gateway would be. */
export function isLocalAddress(ip: string): boolean {
  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    if (lower === '::1') return true;
    if (lower.startsWith('::ffff:')) return isLocalAddress(lower.slice(7));
    return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8');
  }
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

/** A multicast group: 224.0.0.0/4 or ff00::/8 (#664). */
export function isMulticastAddress(ip: string): boolean {
  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('::ffff:')) return isMulticastAddress(lower.slice(7));
    return lower.startsWith('ff');
  }
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  return a >= 224 && a <= 239;
}
