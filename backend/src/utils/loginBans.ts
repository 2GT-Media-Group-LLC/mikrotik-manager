/**
 * Banning after failed logins (#405): the rules, without I/O.
 *
 * The brute-force preset counts new connections, because RouterOS's firewall
 * can't see a login fail. RouterOS's log can: every failed login is a line
 * like "login failure for user admin from 203.0.113.9 via ssh". MikroTik
 * Manager already collects those lines, so it can ban the way fail2ban does:
 * enough failures from one address within a few minutes puts it on the
 * preset's mtm-banned list, which the preset's rule drops.
 */
import net from 'net';
import { BAN_TIMES, type BanTime } from './firewallPresets';
import { specialKind, ipv6ToHalves } from './asnDatabase';

export const LOGIN_BAN_KEY = 'login_ban';

export type BanScope = 'device' | 'site' | 'fleet';

export interface LoginBanSettings {
  enabled: boolean;
  /** Failed logins from one address that ban it... */
  failures: number;
  /** ...within this many minutes. */
  windowMin: number;
  ban: BanTime;
  /** Where it's banned: the device it failed on, every device in that device's site, or every device. */
  scope: BanScope;
  /** Private and other non-internet addresses too: off, so someone mistyping on the LAN isn't locked out. */
  includePrivate: boolean;
}

export const LOGIN_BAN_DEFAULTS: LoginBanSettings = {
  enabled: false, failures: 5, windowMin: 10, ban: '1d', scope: 'device', includePrivate: false,
};

const int = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** The stored setting, made usable; anything unreadable falls back to the default. */
export function loginBanSettings(raw: unknown): LoginBanSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = LOGIN_BAN_DEFAULTS;
  return {
    enabled: r.enabled === true,
    failures: int(r.failures, 2, 100, d.failures),
    windowMin: int(r.windowMin, 1, 1440, d.windowMin),
    ban: BAN_TIMES.includes(r.ban as BanTime) ? (r.ban as BanTime) : d.ban,
    scope: r.scope === 'site' || r.scope === 'fleet' ? r.scope : 'device',
    includePrivate: r.includePrivate === true,
  };
}

/** Why a submitted setting can't be saved, or null. */
export function loginBanProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return 'Expected the setting as an object.';
  const r = raw as Record<string, unknown>;
  if ('enabled' in r && typeof r.enabled !== 'boolean') return 'enabled must be true or false.';
  if ('failures' in r && int(r.failures, 2, 100, -1) < 0) return 'Failed logins must be a whole number from 2 to 100.';
  if ('windowMin' in r && int(r.windowMin, 1, 1440, -1) < 0) return 'The window must be 1 to 1440 minutes.';
  if ('ban' in r && !BAN_TIMES.includes(r.ban as BanTime)) return `The ban must be one of ${BAN_TIMES.join(', ')}.`;
  if ('scope' in r && !['device', 'site', 'fleet'].includes(String(r.scope))) return 'Ban on must be device, site or fleet.';
  if ('includePrivate' in r && typeof r.includePrivate !== 'boolean') return 'includePrivate must be true or false.';
  return null;
}

export interface LoginFailure { user: string; address: string; via: string }

const LINE = /login failure for user (.{1,64}?) from ([0-9a-fA-F:.]{3,45}) via ([\w-]{1,20})/i;

/** A RouterOS failed-login line, IPv4 or IPv6, or null. */
export function parseLoginFailure(message: string): LoginFailure | null {
  const m = LINE.exec(message);
  if (!m || net.isIP(m[2]) === 0) return null;
  // One spelling per IPv6 address, so its failures are counted together.
  return { user: m[1], address: net.isIPv6(m[2]) ? m[2].toLowerCase() : m[2], via: m[3].toLowerCase() };
}

/** Where an address's ban list lives: /ip/firewall or /ipv6/firewall. */
export function firewallPathFor(address: string): '/ip/firewall' | '/ipv6/firewall' {
  return net.isIPv6(address) ? '/ipv6/firewall' : '/ip/firewall';
}

/** SQL LIKE pattern for one address's failure lines; the address is checked IPv4 first. */
export function failureLikePattern(address: string): string {
  return `%login failure for user % from ${address} via %`;
}

/** Whether an address may be banned at all, before any device is asked. */
export function bannable(address: string, s: LoginBanSettings, managerAddresses: ReadonlySet<string>): boolean {
  if (net.isIP(address) === 0 || managerAddresses.has(address)) return false;
  if (address === '0.0.0.0' || address.startsWith('127.') || /^::$/.test(address)) return false;
  const kind = specialKind(address);
  // Loopback and multicast never log in from anywhere real.
  if (kind === 'loopback' || kind === 'multicast') return false;
  return s.includePrivate || kind == null;
}

/** An IPv6 address as one 128-bit number. */
const v6 = (ip: string): bigint | null => {
  const h = ipv6ToHalves(ip);
  return h ? (h[0] << 64n) | h[1] : null;
};

/** IPv6 address in a list entry: an address, a range a-b, or a prefix. */
function entryCoversV6(e: string, address: string): boolean {
  const ip = v6(address);
  if (ip === null) return false;
  const range = /^([0-9a-f:.]+)-([0-9a-f:.]+)$/i.exec(e);
  if (range) {
    const [a, b] = [v6(range[1]), v6(range[2])];
    return a !== null && b !== null && ip >= a && ip <= b;
  }
  const [base, len] = e.split('/');
  const n = v6(base);
  if (n === null) return false;
  const bits = len === undefined ? 128 : Number(len);
  if (!Number.isInteger(bits) || bits < 0 || bits > 128) return false;
  const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n);
  return (ip & mask) === (n & mask);
}

/** The address in a RouterOS list entry (an address, a range a-b, or a CIDR); IPv4 or IPv6. */
export function entryCovers(entry: string, address: string): boolean {
  if (net.isIPv6(address)) return entryCoversV6(entry.trim(), address);
  const toInt = (ip: string) => ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
  if (!net.isIPv4(address)) return false;
  const ip = toInt(address);
  const e = entry.trim();
  if (net.isIPv4(e)) return e === address;
  const range = /^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/.exec(e);
  if (range && net.isIPv4(range[1]) && net.isIPv4(range[2])) return ip >= toInt(range[1]) && ip <= toInt(range[2]);
  const cidr = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(e);
  if (cidr && net.isIPv4(cidr[1])) {
    const bits = Number(cidr[2]);
    if (bits > 32) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ip & mask) === (toInt(cidr[1]) & mask);
  }
  return false;
}

export function banComment(count: number, f: LoginFailure): string {
  return `mtm login-ban: ${count} failed logins (${f.via}, user ${f.user.replace(/"/g, '')})`.slice(0, 120);
}
