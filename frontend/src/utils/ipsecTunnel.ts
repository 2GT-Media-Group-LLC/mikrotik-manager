/**
 * The IPsec tunnel form's checks (#469), the same as the server's
 * (backend/src/utils/ipsecSetup.ts), so a problem shows at the field.
 */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/** A DNS name: dot-separated labels, the last one starting with a letter. Label by label, so no backtracking regex. */
function isHostname(s: string): boolean {
  const labels = s.split('.');
  if (s.length > 253 || labels.length < 2) return false;
  return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l)) && /^[a-z]/i.test(labels[labels.length - 1]);
}

export function ipToInt(ip: string): number | null {
  const m = IPV4.exec(ip.trim());
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
const intToIp = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const maskOf = (prefix: number) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);

export interface Cidr { base: number; prefix: number }
export function parseCidr(text: string): Cidr | null {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const n = ipToInt(m[1]);
  const prefix = Number(m[2]);
  if (n === null || prefix > 32) return null;
  return { base: (n & maskOf(prefix)) >>> 0, prefix };
}
export const cidrText = (c: Cidr) => `${intToIp(c.base)}/${c.prefix}`;
export function overlaps(x: Cidr, y: Cidr): boolean {
  const [wide, narrow] = x.prefix <= y.prefix ? [x, y] : [y, x];
  return ((narrow.base & maskOf(wide.prefix)) >>> 0) === wide.base;
}

export const isPeerAddress = (s: string) => ipToInt(s) !== null || isHostname(s);

export function tunnelNameError(name: string): string | null {
  if (!name) return 'Name the tunnel.';
  return /^[a-z0-9][a-z0-9-]{0,22}$/.test(name) ? null : 'Up to 23 lowercase letters, digits and dashes.';
}

export function pskError(psk: string, canKeep: boolean): string | null {
  if (!psk) return canKeep ? null : 'Enter a pre-shared key, or generate one.';
  if (psk.length < 16) return 'At least 16 characters.';
  if (psk.length > 128) return 'At most 128 characters.';
  if (!/^[\x21-\x7e]+$/.test(psk) || /["'\\$`]/.test(psk)) return 'Letters, digits and punctuation, without quotes, backslashes, $ or `.';
  return null;
}

/** A random key: 32 letters and digits, easy to paste into another device. */
export function generatePsk(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** "10.1.0.0/24, 10.2.0.0/24" as networks; each wrong one named. */
export function parseSubnets(text: string): { subnets: string[]; error: string | null } {
  const subnets: string[] = [];
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const c = parseCidr(raw);
    if (!c) return { subnets, error: `${raw} isn't a network: write it as 10.1.0.0/24.` };
    if (c.prefix < 8) return { subnets, error: `${raw} is too wide.` };
    const t = cidrText(c);
    if (!subnets.includes(t)) subnets.push(t);
  }
  return { subnets, error: subnets.length ? null : 'Add at least one network.' };
}

/** The first free /30 in 172.31.255.0/24 that overlaps none of `used`. */
export function freeLinkSubnet(used: string[]): string {
  const taken = used.map(parseCidr).filter((c): c is Cidr => !!c);
  const base = ipToInt('172.31.255.0')!;
  for (let i = 0; i < 64; i++) {
    const c = { base: base + i * 4, prefix: 30 };
    if (!taken.some((t) => overlaps(t, c))) return cidrText(c);
  }
  return '172.31.254.0/30';
}

export const DH_LABEL: Record<string, string> = {
  ecp256: 'Group 19 (ECP 256)',
  ecp384: 'Group 20 (ECP 384)',
  ecp521: 'Group 21 (ECP 521)',
  modp2048: 'Group 14 (MODP 2048), weaker',
  modp3072: 'Group 15 (MODP 3072), weaker',
  modp4096: 'Group 16 (MODP 4096), weaker',
};
export const CIPHER_LABEL: Record<string, string> = {
  'aes-256-gcm': 'AES-256-GCM',
  'aes-128-gcm': 'AES-128-GCM',
  'aes-256-cbc': 'AES-256-CBC with SHA-256',
};
