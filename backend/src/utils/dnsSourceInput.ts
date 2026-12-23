// Checking a DNS log source as an admin enters it (#366 step 3).
//
// The password follows the rule the alert channels learned
// (GHSA-qm4w-hmcg-7rq9): left out, it keeps the saved one, but only while the
// address and its TLS check stay as they were. Pointing a source somewhere
// else, or turning the certificate check off, needs the password typed again,
// so a saved one is never sent to a server it wasn't saved for. A value that
// arrives already encrypted is refused.

import net from 'net';
import { isSealed } from './sealed';
import { stripTrailingSlashes } from './trailingSlashes';
import { isLocalAddress } from '../services/netflow/attribution';

/** The one address NextDNS's API has; what's typed for a NextDNS source is ignored. */
const NEXTDNS_URL = 'https://api.nextdns.io';

export interface DnsSourceInput {
  name: string;
  kind: 'adguard' | 'pihole' | 'technitium' | 'nextdns';
  site_id: number;
  url: string;
  username: string;
  /** undefined: keep the saved password (an update), '' : none. */
  password?: string;
  tls_verify: boolean;
  enabled: boolean;
  /** NextDNS: the site's public addresses, comma separated. */
  public_addresses: string;
}

export interface SavedSource { url: string; tls_verify: boolean; password: string }

/** A base address MikroMan may call: http(s), no credentials, no query or fragment. */
export function urlError(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 500) return 'Enter the server\'s web address, like http://192.168.88.2.';
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return 'That isn\'t a valid address.'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The address must start with http:// or https://.';
  if (u.username || u.password) return 'Put the username and password in their own fields, not in the address.';
  if (u.search || u.hash) return 'Leave out anything after ? or #.';
  return null;
}

/** The site's public addresses as typed (commas, spaces or lines between them), tidied, or what's wrong. */
export function parsePublicAddresses(raw: unknown): { value: string } | { error: string } {
  if (raw === undefined || raw === null) return { value: '' };
  if (typeof raw !== 'string' || raw.length > 1000) return { error: 'The public addresses are up to 1,000 characters.' };
  const list = [...new Set(raw.split(/[\s,]+/).filter(Boolean).map((s) => s.toLowerCase()))];
  for (const item of list) {
    const [ip, bits, extra] = item.split('/');
    const v = net.isIP(ip);
    const max = v === 6 ? 128 : 32;
    const min = v === 6 ? 16 : 8;
    if (!v || extra !== undefined || (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) < min || Number(bits) > max))) {
      return { error: `${item.slice(0, 60)} isn't an address or network, like 203.0.113.5 or 2001:db8:10::/48.` };
    }
    if (isLocalAddress(ip)) return { error: `${item} is a private address. Enter the one the site has on the internet.` };
  }
  return { value: list.join(', ') };
}

/** The input checked, or what's wrong with it. `saved` is the source being edited. */
export function parseDnsSource(body: Record<string, unknown>, saved?: SavedSource): { value: DnsSourceInput } | { error: string; field: string } {
  const kind = body.kind === undefined ? 'adguard' : body.kind;
  if (kind !== 'adguard' && kind !== 'pihole' && kind !== 'technitium' && kind !== 'nextdns') return { error: 'Choose AdGuard Home, Pi-hole, Technitium DNS or NextDNS.', field: 'kind' };
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) return { error: 'Give the source a name, up to 100 characters.', field: 'name' };
  const siteId = Number(body.site_id);
  if (!Number.isSafeInteger(siteId) || siteId <= 0) return { error: 'Choose the site whose clients use this DNS server.', field: 'site_id' };
  const cloud = kind === 'nextdns';
  const ue = cloud ? null : urlError(body.url);
  if (ue) return { error: ue, field: 'url' };
  const url = cloud ? NEXTDNS_URL : stripTrailingSlashes(String(body.url).trim());
  const typedName = body.username === undefined || body.username === null ? '' : body.username;
  if (typeof typedName !== 'string' || typedName.length > 200) return { error: 'The username is up to 200 characters.', field: 'username' };
  const username = cloud ? typedName.trim() : typedName;
  if (cloud) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(username)) return { error: 'Enter the profile\'s ID, as NextDNS shows it on its Setup page (like abc123).', field: 'username' };
  }
  const pub = cloud ? parsePublicAddresses(body.public_addresses) : { value: '' };
  if ('error' in pub) return { error: pub.error, field: 'public_addresses' };
  const tlsVerify = cloud || body.tls_verify === undefined ? true : body.tls_verify;
  const enabled = body.enabled === undefined ? true : body.enabled;
  if (typeof tlsVerify !== 'boolean' || typeof enabled !== 'boolean') return { error: 'tls_verify and enabled are true or false.', field: 'tls_verify' };

  let password: string | undefined;
  if (body.password !== undefined && body.password !== null) {
    if (typeof body.password !== 'string' || body.password.length > 500) return { error: 'The password is up to 500 characters.', field: 'password' };
    const typed: string = cloud ? body.password.trim() : body.password;
    if (isSealed(typed)) return { error: 'Enter the password itself. A value starting with "enc:" isn\'t accepted.', field: 'password' };
    password = typed;
    if (cloud && !/^[\x21-\x7e]+$/.test(typed)) return { error: 'Enter the API key from your NextDNS account page.', field: 'password' };
  }
  if (cloud && password === undefined && !saved?.password) return { error: 'Enter the API key from your NextDNS account page.', field: 'password' };
  if (password === undefined && saved && saved.password) {
    const moved = url !== saved.url || (saved.tls_verify && !tlsVerify);
    if (moved) return { error: 'The address or its certificate check changed, so enter the password again.', field: 'password' };
  }
  // NextDNS: the profile's ID is the username, the API key the password. Pi-hole logs in with a password alone; Technitium with a token alone, or a username and password.
  return { value: { name, kind, site_id: siteId, url, username: kind === 'pihole' ? '' : username, password, tls_verify: tlsVerify, enabled, public_addresses: pub.value } };
}
