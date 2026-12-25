/**
 * OIDC provider configuration, persisted as a single JSONB row in app_settings
 * under OIDC_SETTINGS_KEY. The client secret is encrypted at rest with the
 * platform's self-healing key (utils/crypto). This key is deliberately excluded
 * from the generic GET/PUT /api/settings surface (see routes/settings.ts) so the
 * secret is only ever written through the dedicated, admin-only OIDC endpoints.
 * OIDC_* environment variables override single fields on every read (#508).
 */
import { query, queryOne } from '../../config/database';
import { encrypt, decrypt } from '../../utils/crypto';
import { readEnvOrFile, envOrFileVariable } from '../../utils/envOrFile';
import type { PollerRole } from '../pollerRole';
import { stripTrailingSlashes } from '../../utils/trailingSlashes';

export const OIDC_SETTINGS_KEY = 'oidc_config';

export type AppRole = 'admin' | 'operator' | 'viewer';
export const APP_ROLES: AppRole[] = ['admin', 'operator', 'viewer'];

export interface OidcConfig {
  enabled: boolean;
  issuer_url: string;
  client_id: string;
  /** AES-GCM ciphertext of the client secret, or null if none set. */
  client_secret_encrypted: string | null;
  scopes: string;
  username_claim: string;
  email_claim: string;
  groups_claim: string;
  group_role_map: Record<string, AppRole>;
  default_role: AppRole;
  auto_provision: boolean;
  link_by_verified_email: boolean;
  allowed_email_domains: string[];
  button_label: string;
  /** Optional override for building the redirect URI (else derived from the request). */
  public_base_url: string;
}

export const DEFAULT_OIDC_CONFIG: OidcConfig = {
  enabled: false,
  issuer_url: '',
  client_id: '',
  client_secret_encrypted: null,
  scopes: 'openid profile email',
  username_claim: 'preferred_username',
  email_claim: 'email',
  groups_claim: 'groups',
  group_role_map: {},
  default_role: 'viewer',
  auto_provision: true,
  link_by_verified_email: true,
  allowed_email_domains: [],
  button_label: 'Sign in with SSO',
  public_base_url: '',
};

// ─── Settings from the environment (#508) ──────────────────────────────────────
// One OIDC_* variable per field. A variable that is set overrides the stored
// value on every read (it doesn't seed the database), so a config kept in Git
// stays the source of truth. An unset or empty variable leaves the field to
// the settings page. The secret from the environment stays in memory: it is
// never written to the database, so key rotation and backups never see it.

/** A config field the environment can set; `client_secret` stands for the secret. */
export type OidcEnvField = Exclude<keyof OidcConfig, 'client_secret_encrypted'> | 'client_secret';

type EnvKind = 'text' | 'url' | 'bool' | 'role' | 'roleMap' | 'list' | 'secret';

/** Each field and its variable, in the order the settings page shows them. */
const ENV_FIELDS: ReadonlyArray<[OidcEnvField, string, EnvKind]> = [
  ['enabled', 'OIDC_ENABLED', 'bool'],
  ['issuer_url', 'OIDC_ISSUER_URL', 'url'],
  ['client_id', 'OIDC_CLIENT_ID', 'text'],
  ['client_secret', 'OIDC_CLIENT_SECRET', 'secret'], // or OIDC_CLIENT_SECRET_FILE
  ['scopes', 'OIDC_SCOPES', 'text'],
  ['username_claim', 'OIDC_USERNAME_CLAIM', 'text'],
  ['email_claim', 'OIDC_EMAIL_CLAIM', 'text'],
  ['groups_claim', 'OIDC_GROUPS_CLAIM', 'text'],
  ['group_role_map', 'OIDC_GROUP_ROLE_MAP', 'roleMap'],
  ['default_role', 'OIDC_DEFAULT_ROLE', 'role'],
  ['auto_provision', 'OIDC_AUTO_PROVISION', 'bool'],
  ['link_by_verified_email', 'OIDC_LINK_BY_VERIFIED_EMAIL', 'bool'],
  ['allowed_email_domains', 'OIDC_ALLOWED_EMAIL_DOMAINS', 'list'],
  ['button_label', 'OIDC_BUTTON_LABEL', 'text'],
  ['public_base_url', 'OIDC_PUBLIC_BASE_URL', 'url'],
];
const SECRET_VARIABLE = 'OIDC_CLIENT_SECRET';

const BOOLEANS = new Map<string, boolean>([
  ['true', true], ['1', true], ['yes', true], ['on', true],
  ['false', false], ['0', false], ['no', false], ['off', false],
]);
const isAppRole = (r: string): r is AppRole => (APP_ROLES as string[]).includes(r);

/** The comma-separated entries of a list; a list of only commas is a mistake. */
function listEntries(raw: string, invalid: (why: string) => Error): string[] {
  const entries = raw.split(',').map((e) => e.trim()).filter(Boolean);
  if (!entries.length) throw invalid('no entries');
  return entries;
}

/** One variable's value as the field's type; throws `Invalid OIDC_<NAME>: …`. */
function parseEnvValue(kind: EnvKind, raw: string, variable: string): unknown {
  const invalid = (why: string) => new Error(`Invalid ${variable}: ${why}`);
  switch (kind) {
    case 'url': {
      let url: URL;
      try { url = new URL(raw); } catch { throw invalid('not a valid URL'); }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('the URL must start with http:// or https://');
      return raw;
    }
    case 'bool': {
      const value = BOOLEANS.get(raw.toLowerCase());
      if (value === undefined) throw invalid('use true or false (or 1/0, yes/no, on/off)');
      return value;
    }
    case 'role': {
      const role = raw.toLowerCase();
      // The same rule as the settings page: admin comes from a group mapping.
      if (role === 'admin') throw invalid('the default role cannot be admin — grant admin via an explicit group → role mapping instead');
      if (!isAppRole(role)) throw invalid(`"${raw}" is not a role (use operator or viewer)`);
      return role;
    }
    case 'roleMap': {
      // group=role,group2=role. The last = splits, so a group name may hold one.
      const pairs: Array<[string, AppRole]> = [];
      for (const entry of listEntries(raw, invalid)) {
        const at = entry.lastIndexOf('=');
        const group = at < 0 ? '' : entry.slice(0, at).trim();
        if (!group) throw invalid(`"${entry}" is not group=role (use group=role,group2=role)`);
        const role = entry.slice(at + 1).trim();
        if (!isAppRole(role.toLowerCase())) throw invalid(`"${role}" is not a role for group "${group}" (use admin, operator or viewer)`);
        if (pairs.some(([g]) => g === group)) throw invalid(`group "${group}" is listed twice`);
        pairs.push([group, role.toLowerCase() as AppRole]);
      }
      return Object.fromEntries(pairs);
    }
    case 'list':
      return listEntries(raw, invalid);
    default:
      return raw;
  }
}

interface OidcEnv {
  /** The fields the environment sets, as typed values (never the secret). */
  values: Partial<OidcConfig>;
  /** Each field the environment sets, and the variable it comes from. */
  managed: Map<OidcEnvField, string>;
}

function readOidcEnv(env: NodeJS.ProcessEnv = process.env): OidcEnv {
  const values: Record<string, unknown> = {};
  const managed = new Map<OidcEnvField, string>();
  for (const [field, variable, kind] of ENV_FIELDS) {
    if (kind === 'secret') {
      // Which variable is set is enough here: the file is read only for the
      // secret itself, so a read failing later can't break every config load.
      const set = envOrFileVariable(variable, env);
      if (set) managed.set(field, set);
      continue;
    }
    const raw = env[variable]?.trim();
    if (!raw) continue;
    values[field] = parseEnvValue(kind, raw, variable);
    managed.set(field, variable);
  }
  return { values: values as Partial<OidcConfig>, managed };
}

/**
 * Check the OIDC_* variables at start, so an invalid one stops the backend
 * rather than failing a sign-in later. Returns the variables in use (names
 * only, for the log).
 */
export function validateOidcEnv(): string[] {
  const env = readOidcEnv();
  primeEnvSecret();
  return [...env.managed.values()];
}

/**
 * The check at start (index.ts): an invalid OIDC_* variable throws, which
 * stops the backend before it waits for the database. Poll workers (#301)
 * sign nobody in, so they skip it. Logs the variables in use, names only.
 */
export function checkOidcEnvAtStart(role: PollerRole): void {
  if (role === 'worker') return;
  const variables = validateOidcEnv();
  if (variables.length) console.log(`[oidc] SSO settings from the environment: ${variables.join(', ')}`);
}

// The secret file is read again for each use, so a rotated Kubernetes secret
// is picked up without a restart. If a later read fails, the last secret read
// from the same file is kept, with a warning naming the variable only.
let lastFileSecret: { file: string; value: string } | null = null;
let warnedFileSecret = false;

/**
 * The secret from OIDC_CLIENT_SECRET(_FILE), if set; a blank variable, or an
 * unreadable or empty file, throws. A secret that isn't blank is kept as it
 * is, spaces included.
 */
function readEnvSecret(): string | undefined {
  const secret = readEnvOrFile(SECRET_VARIABLE);
  if (!secret) return undefined;
  if (secret.variable === SECRET_VARIABLE) {
    if (!secret.value.trim()) throw new Error(`Invalid ${SECRET_VARIABLE}: it is blank`);
  } else {
    if (!secret.value) throw new Error(`Invalid ${secret.variable}: the file is empty`);
    lastFileSecret = { file: process.env[secret.variable] as string, value: secret.value };
    warnedFileSecret = false;
  }
  return secret.value;
}

/**
 * Read the secret once at start, for two effects: a bad value or a file that
 * can't be read throws there, and a secret file read then becomes the
 * last-good secret envSecret() falls back on if the file goes away later.
 */
function primeEnvSecret(): void {
  readEnvSecret();
}

function envSecret(): string | undefined {
  try {
    return readEnvSecret();
  } catch (e) {
    if (!lastFileSecret || lastFileSecret.file !== process.env[`${SECRET_VARIABLE}_FILE`]) throw e;
    if (!warnedFileSecret) {
      console.warn(`[oidc] ${(e as Error).message}; using the client secret read from it before`);
      warnedFileSecret = true;
    }
    return lastFileSecret.value;
  }
}

/** The fields the environment sets, as GET /config reports them. */
export function oidcEnvManaged(): OidcEnvField[] {
  return [...readOidcEnv().managed.keys()];
}

/**
 * Each field the environment sets and the variable in use, as GET /config
 * reports them, in the order of oidcEnvManaged(): `client_secret` names
 * OIDC_CLIENT_SECRET_FILE when the secret comes from a file.
 */
export function oidcEnvVariables(): Partial<Record<OidcEnvField, string>> {
  return Object.fromEntries(readOidcEnv().managed);
}

/** Equal as JSON values, ignoring the order of object keys. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const x = a as Record<string, unknown>;
    const y = b as Record<string, unknown>;
    const keys = Object.keys(x);
    return keys.length === Object.keys(y).length
      && keys.every((k) => Object.prototype.hasOwnProperty.call(y, k) && sameValue(x[k], y[k]));
  }
  return a === b;
}

/**
 * The refusal for a change to a field the environment sets, or null. The
 * settings page sends the whole form, so a field echoed back unchanged is
 * fine; any value for the secret is a change.
 */
export function envManagedChange(body: Record<string, unknown>, effective: OidcConfig): string | null {
  for (const [field, variable] of readOidcEnv().managed) {
    const value = body[field];
    if (value === undefined) continue;
    if (field === 'client_secret' || !sameValue(value, effective[field])) {
      return `${field} is set by the ${variable} environment variable and can't be changed here.`;
    }
  }
  return null;
}

/** The config as stored, without the environment. */
async function loadStoredOidcConfig(): Promise<OidcConfig> {
  const row = await queryOne<{ value: Partial<OidcConfig> }>(
    `SELECT value FROM app_settings WHERE key = $1`,
    [OIDC_SETTINGS_KEY]
  );
  return { ...DEFAULT_OIDC_CONFIG, ...(row?.value ?? {}) };
}

/** The effective config: the stored one, with every field the environment sets. */
export async function loadOidcConfig(): Promise<OidcConfig> {
  const env = readOidcEnv();
  return { ...(await loadStoredOidcConfig()), ...env.values };
}

/**
 * Persist config. `newSecret` (plaintext) is encrypted and stored; pass undefined
 * to keep the existing secret, or '' to clear it. Fields the environment sets
 * are left as stored, so no value from the environment reaches the database.
 * Returns the effective config.
 */
export async function saveOidcConfig(
  patch: Partial<OidcConfig>,
  newSecret?: string
): Promise<OidcConfig> {
  const env = readOidcEnv();
  const current = await loadStoredOidcConfig();
  const own = Object.fromEntries(Object.entries(patch).filter(([k]) => !env.managed.has(k as OidcEnvField)));
  const merged: OidcConfig = { ...current, ...own };

  if (newSecret !== undefined && !env.managed.has('client_secret')) {
    merged.client_secret_encrypted = newSecret ? encrypt(newSecret) : null;
  }

  await query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [OIDC_SETTINGS_KEY, JSON.stringify(merged)]
  );
  return { ...merged, ...env.values };
}

/**
 * Whether an issuer is another provider than `current`, which the saved client
 * secret would be sent to at the next sign-in. A trailing slash is the same one,
 * and no issuer at all is nowhere to send it.
 */
export function issuerMoved(next: unknown, current: string): boolean {
  if (next === undefined) return false;
  const to = stripTrailingSlashes(String(next ?? '').trim());
  return to !== '' && to !== stripTrailingSlashes(current.trim());
}

/** The client secret: OIDC_CLIENT_SECRET(_FILE) when set, else the stored one. */
export function getClientSecret(config: OidcConfig): string | null {
  const fromEnv = envSecret();
  if (fromEnv !== undefined) return fromEnv;
  if (!config.client_secret_encrypted) return null;
  try {
    return decrypt(config.client_secret_encrypted);
  } catch {
    return null;
  }
}

/** Config shape safe to return to an admin UI — no secret material. */
export function maskedConfig(config: OidcConfig): Omit<OidcConfig, 'client_secret_encrypted'> & { has_secret: boolean } {
  const { client_secret_encrypted, ...rest } = config;
  // A secret file is checked to be readable and not empty at start.
  return { ...rest, has_secret: !!envOrFileVariable(SECRET_VARIABLE) || !!client_secret_encrypted };
}
