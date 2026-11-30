import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { isIP } from 'net';

/** Prefix used on every Active Directory collector bearer token. */
export const AD_TOKEN_PREFIX = 'mtm_ad_';

/** Hard ceiling on events accepted in a single ingest request. */
export const MAX_INGEST_BATCH = 500;

export const MIN_TTL_MINUTES = 5;
export const MAX_TTL_MINUTES = 10_080; // 7 days
export const DEFAULT_TTL_MINUTES = 480; // 8 hours

export type AdEventAction = 'logon' | 'kerberos' | 'heartbeat' | 'logoff';

export interface AdSourceInput {
  name: string;
  site_id: number;
  domain: string;
  session_ttl_minutes: number;
  enabled: boolean;
}

export interface NormalizedAdEvent {
  ip_address: string;
  username: string;
  domain: string;
  display_name: string | null;
  hostname: string | null;
  action: AdEventAction;
  occurred_at: Date;
  expires_at: Date;
}

export interface ParsedIngestBatch {
  accepted: NormalizedAdEvent[];
  ignored: number;
  rejected: number;
  errors: string[];
}

const VALID_ACTIONS = new Set<AdEventAction>(['logon', 'kerberos', 'heartbeat', 'logoff']);

const IGNORED_ACCOUNTS = new Set([
  'system',
  'local service',
  'network service',
  'anonymous logon',
  'anonymous',
  'guest',
  'krbtgt',
  'iusr',
  'defaultaccount',
  'wdagutilityaccount',
  'font driver host',
]);

/** Strip ASCII control characters and surrounding whitespace. */
function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

/**
 * Generate a cryptographically random collector token and its SHA-256 hash.
 * Only the hash and short display prefix are persisted in PostgreSQL.
 */
export function generateCollectorToken(): { token: string; hash: string; prefix: string } {
  const token = `${AD_TOKEN_PREFIX}${randomBytes(24).toString('hex')}`;
  return {
    token,
    hash: hashCollectorToken(token),
    prefix: token.slice(0, 14),
  };
}

/** SHA-256 hex digest of a collector token. */
export function hashCollectorToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Constant-time verification of a bearer token against a stored SHA-256 hex hash. */
export function verifyCollectorToken(token: string, storedHash: string): boolean {
  if (!token.startsWith(AD_TOKEN_PREFIX) || storedHash.length !== 64) return false;
  const candidate = Buffer.from(hashCollectorToken(token), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (candidate.length !== expected.length || candidate.length !== 32) return false;
  return timingSafeEqual(candidate, expected);
}

/**
 * Normalize and validate an IPv4 or IPv6 client address.
 * Strips IPv4-mapped IPv6 prefixes (`::ffff:10.0.0.5`) and rejects loopback,
 * unspecified, link-local, and multicast addresses that never identify a client.
 */
export function normalizeClientIp(raw: unknown): string | null {
  let s = cleanText(raw, 64);
  if (!s) return null;
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  // Strip IPv6 zone index if present (e.g. fe80::1%eth0)
  const pct = s.indexOf('%');
  if (pct !== -1) s = s.slice(0, pct);
  if (/^::ffff:/i.test(s)) {
    const v4 = s.slice(7);
    if (isIP(v4) === 4) s = v4;
  }
  const family = isIP(s);
  if (family === 4) {
    const parts = s.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 127) return null; // unspecified / loopback
    if (a === 169 && b === 254) return null; // IPv4 link-local
    if (a >= 224) return null; // multicast / reserved
    return parts.join('.');
  }
  if (family === 6) {
    const lower = s.toLowerCase();
    if (lower === '::' || lower === '::1') return null;
    if (lower.startsWith('fe80:') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return null;
    if (lower.startsWith('ff')) return null;
    return lower;
  }
  return null;
}

/**
 * True for machine accounts (`WORKSTATION$`) and built-in Windows service
 * principals that frequently appear in Security Event Logs but are not users.
 */
export function isIgnoredAccount(username: string): boolean {
  const lower = username.trim().toLowerCase();
  if (!lower || lower === '-') return true;
  if (lower.endsWith('$')) return true;
  if (IGNORED_ACCOUNTS.has(lower)) return true;
  if (lower.startsWith('dwm-') || lower.startsWith('umfd-') || lower.startsWith('iwam_')) return true;
  return false;
}

/**
 * Split `DOMAIN\user`, `user@domain.tld`, or a bare username into normalized
 * `{ username, domain }`.
 */
export function parseIdentityPrincipal(
  rawUsername: unknown,
  rawDomain: unknown,
  fallbackDomain = '',
): { username: string; domain: string } | null {
  const u = cleanText(rawUsername, 255);
  let domain = cleanText(rawDomain, 255);
  if (!u) return null;

  let username = u;
  const slash = u.indexOf('\\');
  if (slash !== -1) {
    const prefix = u.slice(0, slash).trim();
    const rest = u.slice(slash + 1).trim();
    if (!rest) return null;
    username = rest;
    if (!domain && prefix) domain = prefix;
  } else {
    const at = u.indexOf('@');
    if (at > 0 && at < u.length - 1) {
      username = u.slice(0, at).trim();
      const suffix = u.slice(at + 1).trim();
      if (!domain && suffix) domain = suffix;
    }
  }

  if (!username) return null;
  if (!domain && fallbackDomain) domain = cleanText(fallbackDomain, 255);
  return { username, domain };
}

/**
 * Clean a workstation hostname from Windows events or DNS.
 * Strips leading `\\` and trailing `.` and ignores placeholders or raw IPs.
 */
export function normalizeHostname(raw: unknown): string | null {
  let h = cleanText(raw, 255);
  if (!h || h === '-' || h === 'localhost') return null;
  h = h.replace(/^\\+/, '').replace(/\.+$/, '').trim();
  if (!h || h === '-' || isIP(h) !== 0) return null;
  if (!/^[a-zA-Z0-9._-]+$/.test(h)) return null;
  return h.slice(0, 255);
}

/** Parse a single ingest request body (single event or `{ events: [...] }`). */
export function parseIngestPayload(
  body: unknown,
  sourceDomain: string,
  defaultTtlMinutes: number,
  now: Date = new Date(),
): ParsedIngestBatch | { error: string } {
  if (!body || typeof body !== 'object') {
    return { error: 'Request body must be a JSON object' };
  }
  const obj = body as Record<string, unknown>;
  const rawList = Array.isArray(obj.events) ? obj.events : [obj];
  if (rawList.length === 0) {
    return { accepted: [], ignored: 0, rejected: 0, errors: [] };
  }
  if (rawList.length > MAX_INGEST_BATCH) {
    return { error: `Too many events in one batch (maximum ${MAX_INGEST_BATCH})` };
  }

  const ttlMin = Math.min(
    MAX_TTL_MINUTES,
    Math.max(MIN_TTL_MINUTES, Number.isFinite(defaultTtlMinutes) ? Math.round(defaultTtlMinutes) : DEFAULT_TTL_MINUTES),
  );
  const accepted: NormalizedAdEvent[] = [];
  const errors: string[] = [];
  let ignored = 0;
  let rejected = 0;

  for (const [i, item] of rawList.entries()) {
    if (!item || typeof item !== 'object') {
      rejected++;
      if (errors.length < 10) errors.push(`events[${i}]: expected an object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawAction = cleanText(rec.action ?? rec.event_type ?? 'logon', 32).toLowerCase() as AdEventAction;
    const action: AdEventAction = VALID_ACTIONS.has(rawAction) ? rawAction : 'logon';

    const ip = normalizeClientIp(rec.ip ?? rec.ip_address);
    if (!ip) {
      // Loopback / empty / link-local addresses are common in Windows 4624 noise;
      // treat explicit non-client IPs as ignored when the raw string looks like an IP
      // or empty placeholder ('-'), otherwise rejected.
      const rawStr = cleanText(rec.ip ?? rec.ip_address, 64);
      if (!rawStr || rawStr === '-' || isIP(rawStr.replace(/^::ffff:/i, '').split('%')[0]) !== 0) {
        ignored++;
      } else {
        rejected++;
        if (errors.length < 10) errors.push(`events[${i}]: invalid ip address`);
      }
      continue;
    }

    const principal = parseIdentityPrincipal(rec.username ?? rec.user, rec.domain, sourceDomain);
    if (!principal) {
      if (action === 'logoff') {
        // Allow IP-only logoff events to clear whoever is mapped to that IP.
        accepted.push({
          ip_address: ip,
          username: '',
          domain: cleanText(rec.domain, 255) || sourceDomain,
          display_name: null,
          hostname: normalizeHostname(rec.hostname ?? rec.workstation),
          action: 'logoff',
          occurred_at: now,
          expires_at: now,
        });
        continue;
      }
      rejected++;
      if (errors.length < 10) errors.push(`events[${i}]: username is required`);
      continue;
    }

    if (isIgnoredAccount(principal.username)) {
      ignored++;
      continue;
    }

    // Parse optional timestamp; clamp future timestamps slightly ahead of clock skew.
    let occurredAt = now;
    if (rec.timestamp !== undefined && rec.timestamp !== null && rec.timestamp !== '') {
      const parsed = new Date(String(rec.timestamp));
      if (!Number.isNaN(parsed.getTime())) {
        const maxFuture = now.getTime() + 5 * 60_000;
        occurredAt = parsed.getTime() > maxFuture ? now : parsed;
      }
    }

    const customTtl = Number(rec.ttl_minutes);
    const effectiveTtl = Number.isFinite(customTtl) && customTtl >= MIN_TTL_MINUTES && customTtl <= MAX_TTL_MINUTES
      ? Math.round(customTtl)
      : ttlMin;
    const expiresAt = new Date(Math.max(now.getTime(), occurredAt.getTime()) + effectiveTtl * 60_000);

    const displayName = cleanText(rec.display_name ?? rec.full_name, 255) || null;
    const hostname = normalizeHostname(rec.hostname ?? rec.workstation);

    accepted.push({
      ip_address: ip,
      username: principal.username,
      domain: principal.domain,
      display_name: displayName,
      hostname,
      action,
      occurred_at: occurredAt,
      expires_at: expiresAt,
    });
  }

  return { accepted, ignored, rejected, errors };
}

/** Validate create/update payload for an AD identity source. */
export function parseAdSourceInput(
  raw: Record<string, unknown>,
): { value: AdSourceInput } | { error: string; field: string } {
  const name = cleanText(raw.name, 100);
  if (!name) return { error: 'Give this source a name.', field: 'name' };

  const siteId = Number(raw.site_id);
  if (!Number.isSafeInteger(siteId) || siteId <= 0) {
    return { error: 'Choose a site.', field: 'site_id' };
  }

  const domain = cleanText(raw.domain, 255);
  if (domain && !/^[a-zA-Z0-9._-]+$/.test(domain)) {
    return { error: 'Domain may only contain letters, digits, dots, underscores, and hyphens.', field: 'domain' };
  }

  const ttlRaw = raw.session_ttl_minutes === undefined || raw.session_ttl_minutes === ''
    ? DEFAULT_TTL_MINUTES
    : Number(raw.session_ttl_minutes);
  if (!Number.isFinite(ttlRaw) || ttlRaw < MIN_TTL_MINUTES || ttlRaw > MAX_TTL_MINUTES) {
    return {
      error: `Session timeout must be between ${MIN_TTL_MINUTES} and ${MAX_TTL_MINUTES} minutes.`,
      field: 'session_ttl_minutes',
    };
  }

  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);

  return {
    value: {
      name,
      site_id: siteId,
      domain,
      session_ttl_minutes: Math.round(ttlRaw),
      enabled,
    },
  };
}
