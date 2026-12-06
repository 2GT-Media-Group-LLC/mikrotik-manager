/**
 * SSO settings from OIDC_* environment variables (#508): a variable that is
 * set overrides the stored value on every read, the secret stays in memory,
 * and an invalid value stops the backend at start.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockQuery = jest.fn();
const mockQueryOne = jest.fn();
jest.mock('../../../config/database', () => ({
  query: (...a: unknown[]) => mockQuery(...a),
  queryOne: (...a: unknown[]) => mockQueryOne(...a),
}));

import { encrypt } from '../../../utils/crypto';
import {
  loadOidcConfig, saveOidcConfig, getClientSecret, maskedConfig, validateOidcEnv, oidcEnvManaged,
  oidcEnvVariables, checkOidcEnvAtStart, DEFAULT_OIDC_CONFIG, type OidcConfig,
} from '../oidcConfig';

const savedEnv = { ...process.env };
let stored: Partial<OidcConfig> | null;
let dir: string;

beforeEach(() => {
  for (const k of Object.keys(process.env)) if (k.startsWith('OIDC_')) delete process.env[k];
  stored = null;
  mockQuery.mockReset().mockResolvedValue([]);
  mockQueryOne.mockReset().mockImplementation(async () => (stored ? { value: stored } : null));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-oidc-env-'));
});
afterEach(() => {
  process.env = { ...savedEnv };
  fs.rmSync(dir, { recursive: true, force: true });
});

const secretFile = (content: string): string => {
  const p = path.join(dir, 'client_secret');
  fs.writeFileSync(p, content);
  return p;
};
/** The JSON written to app_settings by the last save. */
const written = (): Record<string, unknown> => {
  const call = mockQuery.mock.calls.find((c) => /INSERT INTO app_settings/.test(String(c[0])));
  return JSON.parse((call as unknown[][])[1][1] as unknown as string);
};

describe('without any OIDC_* variable', () => {
  it('loads and saves exactly as before', async () => {
    stored = { enabled: true, issuer_url: 'https://db.example', client_id: 'db' };
    expect(await loadOidcConfig()).toEqual({ ...DEFAULT_OIDC_CONFIG, ...stored });
    expect(oidcEnvManaged()).toEqual([]);
    expect(validateOidcEnv()).toEqual([]);

    const saved = await saveOidcConfig({ client_id: 'new' }, 'pw');
    expect(written()).toEqual({ ...DEFAULT_OIDC_CONFIG, ...stored, client_id: 'new', client_secret_encrypted: expect.any(String) });
    expect(getClientSecret(saved)).toBe('pw');
    expect(maskedConfig(saved).has_secret).toBe(true);
  });
});

describe('S1/S2: one variable per field, overriding the stored value', () => {
  it('overrides only the fields that are set', async () => {
    stored = { issuer_url: 'https://db.example', client_id: 'db', scopes: 'openid' };
    process.env.OIDC_CLIENT_ID = 'from-env';
    const config = await loadOidcConfig();
    expect(config.client_id).toBe('from-env');
    expect(config.issuer_url).toBe('https://db.example');
    expect(config.scopes).toBe('openid');
    expect(oidcEnvManaged()).toEqual(['client_id']);
  });

  it('treats an empty variable as not set', async () => {
    stored = { client_id: 'db' };
    process.env.OIDC_CLIENT_ID = '';
    process.env.OIDC_ENABLED = '';
    expect((await loadOidcConfig()).client_id).toBe('db');
    expect(oidcEnvManaged()).toEqual([]);
  });

  it('reads every field from its variable', async () => {
    Object.assign(process.env, {
      OIDC_ENABLED: 'true',
      OIDC_ISSUER_URL: 'https://idp.example/realms/x',
      OIDC_CLIENT_ID: 'mtm',
      OIDC_CLIENT_SECRET: 's3cret',
      OIDC_SCOPES: 'openid profile email groups',
      OIDC_USERNAME_CLAIM: 'upn',
      OIDC_EMAIL_CLAIM: 'mail',
      OIDC_GROUPS_CLAIM: 'roles',
      OIDC_GROUP_ROLE_MAP: 'net-admins=admin, noc = operator,staff=viewer',
      OIDC_DEFAULT_ROLE: 'operator',
      OIDC_AUTO_PROVISION: 'off',
      OIDC_LINK_BY_VERIFIED_EMAIL: 'No',
      OIDC_ALLOWED_EMAIL_DOMAINS: 'corp.com, example.org,',
      OIDC_BUTTON_LABEL: 'Sign in with Corp',
      OIDC_PUBLIC_BASE_URL: 'https://mtm.example',
    });
    const config = await loadOidcConfig();
    expect(config).toEqual({
      ...DEFAULT_OIDC_CONFIG,
      enabled: true,
      issuer_url: 'https://idp.example/realms/x',
      client_id: 'mtm',
      scopes: 'openid profile email groups',
      username_claim: 'upn',
      email_claim: 'mail',
      groups_claim: 'roles',
      group_role_map: { 'net-admins': 'admin', noc: 'operator', staff: 'viewer' },
      default_role: 'operator',
      auto_provision: false,
      link_by_verified_email: false,
      allowed_email_domains: ['corp.com', 'example.org'],
      button_label: 'Sign in with Corp',
      public_base_url: 'https://mtm.example',
    });
    expect(oidcEnvManaged()).toEqual([
      'enabled', 'issuer_url', 'client_id', 'client_secret', 'scopes', 'username_claim', 'email_claim',
      'groups_claim', 'group_role_map', 'default_role', 'auto_provision', 'link_by_verified_email',
      'allowed_email_domains', 'button_label', 'public_base_url',
    ]);
    expect(validateOidcEnv()).toContain('OIDC_CLIENT_SECRET');
  });

  it.each([
    ['true', true], ['TRUE', true], ['1', true], ['yes', true], ['On', true],
    ['false', false], ['0', false], ['no', false], ['OFF', false],
  ])('reads %s as %s', async (raw, value) => {
    stored = { enabled: !value };
    process.env.OIDC_ENABLED = raw;
    expect((await loadOidcConfig()).enabled).toBe(value);
  });

  it('reads the env again on every load, rather than seeding the database once', async () => {
    process.env.OIDC_CLIENT_ID = 'one';
    expect((await loadOidcConfig()).client_id).toBe('one');
    process.env.OIDC_CLIENT_ID = 'two';
    expect((await loadOidcConfig()).client_id).toBe('two');
  });
});

describe('S3: the secret from the environment', () => {
  it('is the one used, over a stored secret', async () => {
    stored = { client_secret_encrypted: encrypt('stored') };
    process.env.OIDC_CLIENT_SECRET = 'from-env';
    const config = await loadOidcConfig();
    expect(getClientSecret(config)).toBe('from-env');
    expect(JSON.stringify(config)).not.toContain('from-env');
  });

  it('can come from a file, read as UTF-8 with one trailing line break removed', async () => {
    process.env.OIDC_CLIENT_SECRET_FILE = secretFile('s3crét\r\n');
    const config = await loadOidcConfig();
    expect(getClientSecret(config)).toBe('s3crét');
    expect(oidcEnvManaged()).toContain('client_secret');
  });

  it('shows as configured although nothing is stored', async () => {
    process.env.OIDC_CLIENT_SECRET = 'from-env';
    const masked = maskedConfig(await loadOidcConfig());
    expect(masked.has_secret).toBe(true);
    expect(JSON.stringify(masked)).not.toContain('from-env');
  });

  it('is never written to the database, and neither is any other env value', async () => {
    stored = { issuer_url: 'https://db.example', client_id: 'db', client_secret_encrypted: encrypt('stored') };
    process.env.OIDC_CLIENT_SECRET = 'from-env';
    process.env.OIDC_ISSUER_URL = 'https://env.example';
    process.env.OIDC_ENABLED = 'yes';
    const saved = await saveOidcConfig({ client_id: 'new', issuer_url: 'https://env.example', enabled: true }, 'ignored');
    const row = written();
    expect(row.issuer_url).toBe('https://db.example');
    expect(row.client_id).toBe('new');
    expect(row.enabled).toBe(false);
    expect(getClientSecret({ ...DEFAULT_OIDC_CONFIG, client_secret_encrypted: row.client_secret_encrypted as string })).toBe('from-env');
    delete process.env.OIDC_CLIENT_SECRET;
    expect(getClientSecret({ ...DEFAULT_OIDC_CONFIG, client_secret_encrypted: row.client_secret_encrypted as string })).toBe('stored');
    expect(JSON.stringify(mockQuery.mock.calls)).not.toContain('from-env');
    // What the save returns is the effective config.
    expect(saved.issuer_url).toBe('https://env.example');
    expect(saved.enabled).toBe(true);
  });
});

describe('S3: a secret file read after start', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  it('picks up a rotated secret without a restart', async () => {
    process.env.OIDC_CLIENT_SECRET_FILE = secretFile('first\n');
    expect(validateOidcEnv()).toEqual(['OIDC_CLIENT_SECRET_FILE']);
    expect(getClientSecret(await loadOidcConfig())).toBe('first');
    secretFile('second\n');
    expect(getClientSecret(await loadOidcConfig())).toBe('second');
  });

  it('keeps the last good secret when the file goes away, and the config still loads', async () => {
    const file = secretFile('good\n');
    process.env.OIDC_CLIENT_SECRET_FILE = file;
    expect(getClientSecret(await loadOidcConfig())).toBe('good');
    fs.rmSync(file);
    const config = await loadOidcConfig();
    expect(oidcEnvManaged()).toEqual(['client_secret']);
    expect(maskedConfig(config).has_secret).toBe(true);
    expect(getClientSecret(config)).toBe('good');
    expect(getClientSecret(config)).toBe('good');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).toContain('OIDC_CLIENT_SECRET_FILE');
    expect(String(warn.mock.calls[0])).not.toContain('good');
    expect(String(warn.mock.calls[0])).not.toContain(file);
  });
});

describe('S4: invalid values stop the backend at start', () => {
  it.each([
    [{ OIDC_ISSUER_URL: 'not a url' }, 'Invalid OIDC_ISSUER_URL: not a valid URL'],
    [{ OIDC_ISSUER_URL: 'ftp://idp.example' }, 'Invalid OIDC_ISSUER_URL: the URL must start with http:// or https://'],
    [{ OIDC_PUBLIC_BASE_URL: 'mtm.example' }, 'Invalid OIDC_PUBLIC_BASE_URL: not a valid URL'],
    [{ OIDC_ENABLED: 'maybe' }, 'Invalid OIDC_ENABLED: use true or false (or 1/0, yes/no, on/off)'],
    [{ OIDC_AUTO_PROVISION: 'y' }, 'Invalid OIDC_AUTO_PROVISION: use true or false (or 1/0, yes/no, on/off)'],
    [{ OIDC_LINK_BY_VERIFIED_EMAIL: '2' }, 'Invalid OIDC_LINK_BY_VERIFIED_EMAIL: use true or false (or 1/0, yes/no, on/off)'],
    [{ OIDC_DEFAULT_ROLE: 'superuser' }, 'Invalid OIDC_DEFAULT_ROLE: "superuser" is not a role (use operator or viewer)'],
    [{ OIDC_DEFAULT_ROLE: 'admin' }, 'Invalid OIDC_DEFAULT_ROLE: the default role cannot be admin — grant admin via an explicit group → role mapping instead'],
    [{ OIDC_GROUP_ROLE_MAP: 'net-admins' }, 'Invalid OIDC_GROUP_ROLE_MAP: "net-admins" is not group=role (use group=role,group2=role)'],
    [{ OIDC_GROUP_ROLE_MAP: '=admin' }, 'Invalid OIDC_GROUP_ROLE_MAP: "=admin" is not group=role (use group=role,group2=role)'],
    [{ OIDC_GROUP_ROLE_MAP: 'noc=root' }, 'Invalid OIDC_GROUP_ROLE_MAP: "root" is not a role for group "noc" (use admin, operator or viewer)'],
    [{ OIDC_GROUP_ROLE_MAP: 'noc=viewer,noc=admin' }, 'Invalid OIDC_GROUP_ROLE_MAP: group "noc" is listed twice'],
    [{ OIDC_GROUP_ROLE_MAP: ',,' }, 'Invalid OIDC_GROUP_ROLE_MAP: no entries'],
    [{ OIDC_ALLOWED_EMAIL_DOMAINS: ' , ,' }, 'Invalid OIDC_ALLOWED_EMAIL_DOMAINS: no entries'],
    [{ OIDC_CLIENT_SECRET: 'a', OIDC_CLIENT_SECRET_FILE: 'oidc-secret.txt' }, 'Set only one of OIDC_CLIENT_SECRET and OIDC_CLIENT_SECRET_FILE'],
  ])('%j → %s', async (env, message) => {
    Object.assign(process.env, env);
    expect(() => validateOidcEnv()).toThrow(new Error(message));
    await expect(loadOidcConfig()).rejects.toThrow(new Error(message));
  });

  // The file itself is read at start and for the secret only, so a read that
  // fails later can't take the settings page or sign-in down.
  it('stops at start on a secret file it cannot read', () => {
    process.env.OIDC_CLIENT_SECRET_FILE = path.join(dir, 'missing');
    expect(() => validateOidcEnv()).toThrow(new Error('Could not read the file specified by OIDC_CLIENT_SECRET_FILE'));
  });

  it('stops at start on an empty secret file', () => {
    process.env.OIDC_CLIENT_SECRET_FILE = secretFile('\n');
    expect(() => validateOidcEnv()).toThrow(new Error('Invalid OIDC_CLIENT_SECRET_FILE: the file is empty'));
  });

  it('returns the variables in use, never their values', () => {
    process.env.OIDC_CLIENT_ID = 'mtm';
    process.env.OIDC_CLIENT_SECRET_FILE = secretFile('s3cret\n');
    expect(validateOidcEnv()).toEqual(['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET_FILE']);
  });

  it.each([' ', '   ', '\t \n'])('stops at start on an OIDC_CLIENT_SECRET of only whitespace (%j)', (blank) => {
    process.env.OIDC_CLIENT_SECRET = blank;
    expect(() => validateOidcEnv()).toThrow(new Error('Invalid OIDC_CLIENT_SECRET: it is blank'));
  });

  it('keeps the spaces around a secret that is not blank', async () => {
    process.env.OIDC_CLIENT_SECRET = ' s3cret ';
    expect(validateOidcEnv()).toEqual(['OIDC_CLIENT_SECRET']);
    expect(getClientSecret(await loadOidcConfig())).toBe(' s3cret ');
  });
});

describe('the check at start', () => {
  let log: jest.SpyInstance;
  beforeEach(() => { log = jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => log.mockRestore());

  it.each(['all', 'api'] as const)('stops the %s role on an invalid variable', (role) => {
    process.env.OIDC_ENABLED = 'maybe';
    expect(() => checkOidcEnvAtStart(role)).toThrow(new Error('Invalid OIDC_ENABLED: use true or false (or 1/0, yes/no, on/off)'));
    process.env.OIDC_ENABLED = 'true';
    process.env.OIDC_CLIENT_SECRET = '  ';
    expect(() => checkOidcEnvAtStart(role)).toThrow(new Error('Invalid OIDC_CLIENT_SECRET: it is blank'));
    expect(log).not.toHaveBeenCalled();
  });

  it('logs the variables in use for the API, by name only', () => {
    process.env.OIDC_ISSUER_URL = 'https://idp.example';
    process.env.OIDC_CLIENT_SECRET = 's3cret';
    expect(checkOidcEnvAtStart('api')).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('[oidc] SSO settings from the environment: OIDC_ISSUER_URL, OIDC_CLIENT_SECRET');
  });

  it('logs nothing without any OIDC_* variable', () => {
    expect(checkOidcEnvAtStart('all')).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
  });

  it('skips the check on a poll worker, which signs nobody in', () => {
    process.env.OIDC_ENABLED = 'maybe';
    process.env.OIDC_CLIENT_SECRET_FILE = path.join(dir, 'missing');
    expect(() => checkOidcEnvAtStart('worker')).not.toThrow();
    expect(log).not.toHaveBeenCalled();
  });
});

describe('the variable in use for each field', () => {
  it('names each variable, and the _FILE form when the secret comes from a file', () => {
    expect(oidcEnvVariables()).toEqual({});
    process.env.OIDC_ISSUER_URL = 'https://idp.example';
    process.env.OIDC_CLIENT_SECRET = 's3cret';
    expect(oidcEnvVariables()).toEqual({ issuer_url: 'OIDC_ISSUER_URL', client_secret: 'OIDC_CLIENT_SECRET' });
    delete process.env.OIDC_CLIENT_SECRET;
    process.env.OIDC_CLIENT_SECRET_FILE = secretFile('s3cret\n');
    expect(oidcEnvVariables()).toEqual({ issuer_url: 'OIDC_ISSUER_URL', client_secret: 'OIDC_CLIENT_SECRET_FILE' });
    expect(Object.keys(oidcEnvVariables())).toEqual(oidcEnvManaged());
  });
});
