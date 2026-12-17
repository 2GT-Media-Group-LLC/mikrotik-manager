/**
 * Clients from a firewall's own API (#595): its ARP table and DHCP leases,
 * for OPNsense and pfSense, read only. Pure: what each API answers, turned
 * into one shape. The reads are in services/firewallApi.ts.
 *
 *   OPNsense            API key and secret (HTTP Basic). ARP: /api/diagnostics/interface/search_arp
 *                       (older: get_arp). Leases from whichever DHCP server runs: dnsmasq
 *                       (/api/dnsmasq/leases/search), Kea (/api/kea/leases4/search) or ISC
 *                       (/api/dhcpv4/leases/search_lease).
 *   pfSense             The built-in API of pfSense 26.07 and later, on port 8443: POST /api/login with
 *                       the username and password base64-encoded gives a token sent as Bearer.
 *                       ARP: GET /api/diag/arp ({arp: [...]}); leases: GET /api/services/dhcp/leases
 *                       ({v4leases: [...]}).
 *   pfSense REST API    The pfSense-pkg-RESTAPI add-on (pfrest, older pfSense), with an X-API-Key:
 *                       /api/v2/diagnostics/arp_table and /api/v2/status/dhcp_server/leases ({data: [...]}).
 */

export type FirewallKind = 'opnsense' | 'pfsense' | 'pfrest';
export const FIREWALL_KINDS: FirewallKind[] = ['opnsense', 'pfsense', 'pfrest'];
export const FIREWALL_PRODUCT: Record<FirewallKind, string> = {
  opnsense: 'OPNsense', pfsense: 'pfSense', pfrest: 'pfSense REST API package',
};

/** One client the firewall knows: its address and MAC, and a host name where a lease gives one. */
export interface FirewallHost { ip: string; mac: string; hostname: string | null; from: 'arp' | 'lease' }

const MAC = /([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** A MAC in lower case, from text that may carry more ("AA:BB:… <small>(Apple, Inc.)</small>"). */
export function cleanMac(v: unknown): string | null {
  const m = typeof v === 'string' ? MAC.exec(v) : null;
  if (!m) return null;
  const mac = m[1].toLowerCase();
  return mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff' ? null : mac;
}

const cleanIp = (v: unknown): string | null => (typeof v === 'string' && IPV4.test(v.trim()) ? v.trim() : null);
const cleanHost = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\.$/, '');
  return t && t !== '*' && t.length <= 255 && !/[\s<>]/.test(t) ? t : null;
};

function host(ip: unknown, mac: unknown, hostname: unknown, from: 'arp' | 'lease'): FirewallHost | null {
  const i = cleanIp(ip); const m = cleanMac(mac);
  return i && m ? { ip: i, mac: m, hostname: cleanHost(hostname), from } : null;
}

const rowsOf = (body: unknown, key: string): Record<string, unknown>[] => {
  const v = Array.isArray(body) ? body : (body as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
};

/**
 * OPNsense's ARP table: {rows: [{ip, mac, hostname, expired, permanent}]}, or an
 * array from the older get_arp. A permanent entry is the firewall's own
 * interface, not a client (seen on 25.7).
 */
export function opnsenseArp(body: unknown): FirewallHost[] {
  return rowsOf(body, 'rows')
    .filter((r) => r.expired !== true && r.expired !== '1' && r.permanent !== true && r.permanent !== '1')
    .map((r) => host(r.ip, r.mac, r.hostname, 'arp'))
    .filter((h): h is FirewallHost => !!h);
}

/**
 * OPNsense's leases, from any of its DHCP servers: {rows: [...]}, the address
 * as `address`, the MAC as `mac` (ISC) or `hwaddr` (Kea, dnsmasq). An expired
 * or free ISC lease isn't anyone's now.
 */
export function opnsenseLeases(body: unknown): FirewallHost[] {
  return rowsOf(body, 'rows')
    .filter((r) => !['expired', 'free', 'released', 'abandoned'].includes(String(r.state ?? r.binding ?? '').toLowerCase()))
    .map((r) => host(r.address, r.mac ?? r.hwaddr, r.hostname ?? r['client-hostname'], 'lease'))
    .filter((h): h is FirewallHost => !!h);
}

/**
 * pfSense 26.07's ARP table: {arp: [{ip, mac, interface, expires, type, dnsresolve}]}.
 * Its only name is a reverse lookup, which isn't the client's own: left out.
 */
export function pfsenseArp(body: unknown): FirewallHost[] {
  return rowsOf(body, 'arp')
    .filter((r) => String(r.expires ?? '').toLowerCase() !== 'expired')
    .map((r) => host(r.ip, r.mac, null, 'arp'))
    .filter((h): h is FirewallHost => !!h);
}

/** pfSense 26.07's leases: {v4leases: [{ip, mac, host, state, type}]}; state is active or idle. */
export function pfsenseLeases(body: unknown): FirewallHost[] {
  return rowsOf(body, 'v4leases')
    .filter((r) => r.state !== 'expired' && r.state !== 'free')
    .map((r) => host(r.ip, r.mac, r.host, 'lease'))
    .filter((h): h is FirewallHost => !!h);
}

/** The REST API package's ARP table: {data: [{ip_address, mac_address, hostname, expires}]}. */
export function pfrestArp(body: unknown): FirewallHost[] {
  return rowsOf(body, 'data')
    .filter((r) => !/expired/i.test(String(r.expires ?? '')) && r.permanent !== true)
    .map((r) => host(r.ip_address, r.mac_address, r.hostname, 'arp'))
    .filter((h): h is FirewallHost => !!h);
}

/** The REST API package's leases: {data: [{ip, mac, hostname, active_status}]}. */
export function pfrestLeases(body: unknown): FirewallHost[] {
  return rowsOf(body, 'data')
    .filter((r) => !/expired|free/i.test(String(r.active_status ?? '')))
    .map((r) => host(r.ip, r.mac, r.hostname, 'lease'))
    .filter((h): h is FirewallHost => !!h);
}

/**
 * The address for each MAC, and a host name where one is known: the ARP
 * table first (what's on the wire now), a lease where ARP hasn't seen it.
 */
export function mergeHosts(hosts: FirewallHost[]): { ips: Map<string, string>; names: Map<string, string> } {
  const ips = new Map<string, string>();
  const names = new Map<string, string>();
  for (const h of hosts.filter((x) => x.from === 'arp')) if (!ips.has(h.mac)) ips.set(h.mac, h.ip);
  for (const h of hosts.filter((x) => x.from === 'lease')) if (!ips.has(h.mac)) ips.set(h.mac, h.ip);
  for (const h of hosts) if (h.hostname && (!names.has(h.mac) || h.from === 'lease')) names.set(h.mac, h.hostname);
  return { ips, names };
}
