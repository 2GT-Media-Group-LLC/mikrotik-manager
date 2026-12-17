/**
 * Reading a firewall's clients over its own API (#595): OPNsense, pfSense
 * 26.07's built-in API, or the pfSense REST API package. Read only: the
 * firewall's ARP table and DHCP leases, see utils/firewallApi.ts.
 */
import { requestJson } from './dns/DnsLogService';
import {
  opnsenseArp, opnsenseLeases, pfsenseArp, pfsenseLeases, pfrestArp, pfrestLeases, FIREWALL_PRODUCT,
  type FirewallHost, type FirewallKind,
} from '../utils/firewallApi';

/** How to reach a firewall's API: decrypted, for one read. */
export interface FirewallApiConfig {
  kind: FirewallKind;
  url: string;
  /** pfSense: the user to log in as. */
  username: string | null;
  /** OPNsense and the REST API package: the API key. */
  key: string | null;
  /** OPNsense: the key's secret; pfSense: the password. */
  secret: string | null;
  tlsVerify: boolean;
}

const base = (url: string) => url.replace(/\/+$/, '');

async function getJson(c: FirewallApiConfig, path: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  return requestJson(`${base(c.url)}${path}`, { headers, tlsVerify: c.tlsVerify, product: FIREWALL_PRODUCT[c.kind] });
}

function refused(c: FirewallApiConfig, status: number): Error {
  const what = c.kind === 'pfsense' ? 'username or password' : c.kind === 'opnsense' ? 'API key or secret' : 'API key';
  if (status === 401) return new Error(`${FIREWALL_PRODUCT[c.kind]} refused the ${what} (HTTP 401).`);
  if (status === 403) {
    return new Error(`${FIREWALL_PRODUCT[c.kind]} accepted the login but won't show the ARP table (HTTP 403): `
      + (c.kind === 'opnsense' ? 'give its user the Diagnostics: ARP Table privilege, and the one for its DHCP server\'s leases.' : 'give it read access to the ARP table and DHCP leases.'));
  }
  return new Error(`${FIREWALL_PRODUCT[c.kind]} answered HTTP ${status}`);
}

/** A GET that may not exist on this version or with this DHCP server: null then. */
async function optional(c: FirewallApiConfig, path: string, headers: Record<string, string>): Promise<unknown | null> {
  try {
    const r = await getJson(c, path, headers);
    if (r.status === 401 || r.status === 403) throw refused(c, r.status);
    if (r.status !== 200) return null;
    // OPNsense answers a turned-off service's endpoint with an error object.
    const b = r.body as { status?: string; errorMessage?: string } | null;
    if (b && typeof b === 'object' && !Array.isArray(b) && (b.status === 'failed' || b.errorMessage)) return null;
    return r.body;
  } catch (e) {
    if (/refused the/.test((e as Error).message)) throw e;
    if (/wasn't JSON/.test((e as Error).message)) return null;
    throw e;
  }
}

async function readOpnsense(c: FirewallApiConfig): Promise<{ arp: FirewallHost[]; leases: FirewallHost[] }> {
  const auth = { Authorization: `Basic ${Buffer.from(`${c.key ?? ''}:${c.secret ?? ''}`).toString('base64')}` };
  const arpBody = await optional(c, '/api/diagnostics/interface/search_arp?rowCount=-1', auth)
    ?? await optional(c, '/api/diagnostics/interface/get_arp', auth)
    ?? await optional(c, '/api/diagnostics/interface/getArp', auth);
  if (arpBody === null) throw new Error('OPNsense gave no ARP table. Is this its web address, and is it 23.1 or later?');
  const leases: FirewallHost[] = [];
  for (const path of ['/api/dnsmasq/leases/search?rowCount=-1', '/api/kea/leases4/search?rowCount=-1', '/api/dhcpv4/leases/search_lease?rowCount=-1']) {
    const body = await optional(c, path, auth);
    if (body !== null) leases.push(...opnsenseLeases(body));
  }
  return { arp: opnsenseArp(arpBody), leases };
}

async function readPfsense(c: FirewallApiConfig): Promise<{ arp: FirewallHost[]; leases: FirewallHost[] }> {
  // Both base64-encoded, as Netgate's own client sends them.
  const b64 = (v: string | null) => Buffer.from(v ?? '').toString('base64');
  const login = await requestJson(`${base(c.url)}/api/login`, {
    method: 'POST', body: { username: b64(c.username), password: b64(c.secret) }, tlsVerify: c.tlsVerify, product: 'pfSense',
  });
  const token = (login.body as { token?: string } | null)?.token;
  if (login.status === 404) throw new Error('No pfSense API there. pfSense 26.07 or later has it on port 8443 (https://firewall:8443); older ones need the REST API package.');
  if (!token) throw new Error(login.status === 200 ? 'pfSense asked for a second factor. Use an account without one for MikroTik Manager.' : `pfSense refused the username or password (HTTP ${login.status})`);
  const auth = { Authorization: `Bearer ${token}` };
  const arp = await getJson(c, '/api/diag/arp', auth);
  if (arp.status !== 200) throw refused(c, arp.status);
  const leases = await optional(c, '/api/services/dhcp/leases', auth);
  return { arp: pfsenseArp(arp.body), leases: leases ? pfsenseLeases(leases) : [] };
}

async function readPfrest(c: FirewallApiConfig): Promise<{ arp: FirewallHost[]; leases: FirewallHost[] }> {
  const auth = { 'X-API-Key': c.key ?? '' };
  const arp = await getJson(c, '/api/v2/diagnostics/arp_table', auth);
  if (arp.status === 404) throw new Error('No REST API package there. Install pfSense-pkg-RESTAPI, or use pfSense 26.07\'s built-in API.');
  if (arp.status !== 200) throw refused(c, arp.status);
  const leases = await optional(c, '/api/v2/status/dhcp_server/leases', auth);
  return { arp: pfrestArp(arp.body), leases: leases ? pfrestLeases(leases) : [] };
}

/** The firewall's ARP table and DHCP leases. */
export async function readFirewall(c: FirewallApiConfig): Promise<{ arp: FirewallHost[]; leases: FirewallHost[] }> {
  try {
    return await (c.kind === 'opnsense' ? readOpnsense(c) : c.kind === 'pfsense' ? readPfsense(c) : readPfrest(c));
  } catch (e) {
    // Node's words for a firewall's own certificate say nothing of what to do about it.
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (/SELF_SIGNED|UNABLE_TO_VERIFY|CERT_|ERR_TLS_CERT/.test(code) || /self-signed certificate|unable to verify|certificate/i.test((e as Error).message)) {
      throw new Error('Its certificate can\'t be checked (most firewalls have their own self-signed one). Untick Check the firewall\'s certificate, or give it one a public CA signed.', { cause: e });
    }
    throw e;
  }
}
