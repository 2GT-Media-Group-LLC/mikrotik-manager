/**
 * GET/PUT /api/auth/oidc/config with settings from OIDC_* environment
 * variables (#508 S5): GET says which fields the environment sets, PUT
 * refuses to change them and never stores their values.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = JSON.parse(JSON.stringify(currentUser));
      next();
    },
  };
});
jest.mock('../../middleware/rateLimitRedis', () => ({ rateLimitRedis: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
jest.mock('../../config/redis', () => ({ redis: {} }));
const mockQuery = jest.fn();
const mockQueryOne = jest.fn();
jest.mock('../../config/database', () => ({
  query: (...a: unknown[]) => mockQuery(...a),
  queryOne: (...a: unknown[]) => mockQueryOne(...a),
  transaction: jest.fn(),
}));
const mockReset = jest.fn();
jest.mock('../../services/oidc/OidcService', () => ({
  beginLogin: jest.fn(), completeLogin: jest.fn(), bindingHash: jest.fn(), discoverProvider: jest.fn(),
  oidcErrorMessage: (e: Error) => e.message,
  resetOidcClientCache: () => mockReset(),
}));

import request from 'supertest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import { encrypt } from '../../utils/crypto';
import { DEFAULT_OIDC_CONFIG, getClientSecret } from '../../services/oidc/oidcConfig';
import { passwordLoginEnabled } from '../../utils/passwordLogin';

const admin = { userId: 1, username: 'a', role: 'admin' };
const operator = { userId: 2, username: 'o', role: 'operator' };
let stored: Record<string, unknown>;
let me: { auth_provider: string; oidc_issuer: string | null; has_password: boolean };
let app: express.Express;
const savedEnv = { ...process.env };

beforeAll(() => {
  app = express();
  app.use(express.json());
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  app.use('/api/auth/oidc', require('../oidc').default);
});

const clearOidcEnv = () => { for (const k of Object.keys(process.env)) if (k.startsWith('OIDC_')) delete process.env[k]; };

beforeEach(() => {
  clearOidcEnv();
  currentUser = admin;
  stored = { enabled: true, issuer_url: 'https://db.example', client_id: 'db', client_secret_encrypted: encrypt('stored') };
  me = { auth_provider: 'local', oidc_issuer: null, has_password: true };
  mockReset.mockReset();
  mockQuery.mockReset().mockResolvedValue([]);
  mockQueryOne.mockReset().mockImplementation(async (sql: string) => {
    if (/FROM app_settings/.test(sql)) return { value: stored };
    if (/FROM users WHERE id/.test(sql)) return me;
    return null;
  });
});
afterEach(() => { process.env = { ...savedEnv }; });

const inserts = () => mockQuery.mock.calls.filter((c) => /INSERT INTO app_settings/.test(String(c[0])));
const writtenRow = () => JSON.parse(String(inserts()[0][1][1]));
const getConfig = () => request(app).get('/api/auth/oidc/config');
const putConfig = (body: Record<string, unknown>) => request(app).put('/api/auth/oidc/config').send(body);

describe('without any OIDC_* variable', () => {
  it('GET reports nothing as env-managed and is otherwise unchanged', async () => {
    const res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.body.env_managed).toEqual([]);
    expect(res.body.env_variables).toEqual({});
    expect(res.body).toMatchObject({ enabled: true, issuer_url: 'https://db.example', client_id: 'db', has_secret: true });
    expect(res.body.redirect_uri).toMatch(/\/api\/auth\/oidc\/callback$/);
    expect('client_secret_encrypted' in res.body).toBe(false);
  });

  it('PUT saves every field and the secret as before', async () => {
    const res = await putConfig({ issuer_url: 'https://new.example', client_id: 'new', client_secret: 'pw' });
    expect(res.status).toBe(200);
    const row = writtenRow();
    expect(row).toMatchObject({ issuer_url: 'https://new.example', client_id: 'new' });
    expect(row.client_secret_encrypted).not.toBe(stored.client_secret_encrypted);
    expect(res.body).toMatchObject({ issuer_url: 'https://new.example', client_id: 'new', has_secret: true, env_managed: [], env_variables: {} });
    expect(mockReset).toHaveBeenCalled();
  });

  it('still keeps an SSO-only admin from turning SSO off', async () => {
    me = { auth_provider: 'oidc', oidc_issuer: 'https://db.example', has_password: false };
    const res = await putConfig({ enabled: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/turning SSO off would lock you out/);
    expect(inserts()).toHaveLength(0);
  });

  // GET and PUT behave as they did before the OIDC_* variables existed.
  const sso = { auth_provider: 'oidc', oidc_issuer: 'https://db.example', has_password: false };
  const effectiveStored = () => ({ ...DEFAULT_OIDC_CONFIG, ...stored });
  const publicDefaults: Record<string, unknown> = { ...DEFAULT_OIDC_CONFIG };
  delete publicDefaults.client_secret_encrypted;

  it('GET returns the stored config, or the defaults when nothing is stored', async () => {
    let res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ...publicDefaults, enabled: true, issuer_url: 'https://db.example', client_id: 'db',
      has_secret: true, env_managed: [], env_variables: {}, redirect_uri: expect.stringMatching(/\/api\/auth\/oidc\/callback$/),
    });
    mockQueryOne.mockImplementation(async (sql: string) => (/FROM users WHERE id/.test(sql) ? me : null));
    res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...publicDefaults, has_secret: false, env_managed: [], env_variables: {}, redirect_uri: expect.any(String) });
  });

  it('PUT sets, keeps and clears the secret as before', async () => {
    let res = await putConfig({ client_id: 'n', client_secret: 'pw' });
    expect(res.status).toBe(200);
    let row = writtenRow();
    expect(row).toEqual({ ...effectiveStored(), client_id: 'n', client_secret_encrypted: expect.any(String) });
    expect(getClientSecret(row)).toBe('pw');

    mockQuery.mockClear();
    res = await putConfig({ client_secret: '' });
    expect(res.status).toBe(200);
    expect(res.body.has_secret).toBe(false);
    row = writtenRow();
    expect(row).toEqual({ ...effectiveStored(), client_secret_encrypted: null });
  });

  it('PUT into an empty table stores the defaults with the change', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => (/FROM users WHERE id/.test(sql) ? me : null));
    const res = await putConfig({ enabled: true, issuer_url: 'https://a', client_id: 'c' });
    expect(res.status).toBe(200);
    expect(writtenRow()).toEqual({ ...DEFAULT_OIDC_CONFIG, enabled: true, issuer_url: 'https://a', client_id: 'c' });
  });

  it('PUT never takes ciphertext or has_secret from the client', async () => {
    const res = await putConfig({ client_secret_encrypted: 'evil', has_secret: false });
    expect(res.status).toBe(200);
    const row = writtenRow();
    expect(row.client_secret_encrypted).toBe(stored.client_secret_encrypted);
    expect(row).not.toHaveProperty('has_secret');
    expect(res.body.has_secret).toBe(true);
  });

  it.each([
    [{ default_role: 'admin' }, 'default_role cannot be admin — grant admin via an explicit group → role mapping instead'],
    [{ group_role_map: { a: 'root' } }, 'Invalid role in group_role_map: root'],
    [{ enabled: true, issuer_url: 'nope' }, 'issuer_url must be a valid URL'],
  ])('PUT %j → 400 %s, nothing saved', async (body, error) => {
    const res = await putConfig(body);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error });
    expect(inserts()).toHaveLength(0);
  });

  it('keeps an SSO-only admin on their provider, allowing the same issuer with a slash', async () => {
    me = sso;
    let res = await putConfig({ issuer_url: 'https://x' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/switching to another one would lock you out/);
    expect(inserts()).toHaveLength(0);
    res = await putConfig({ issuer_url: 'https://db.example/' });
    expect(res.status).toBe(200);
    expect(writtenRow().issuer_url).toBe('https://db.example/');
  });

  it('PASSWORD_LOGIN=false still needs SSO configured', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      process.env.PASSWORD_LOGIN = 'false';
      expect(await passwordLoginEnabled()).toBe(false);
      process.env.PASSWORD_LOGIN = '';
      expect(await passwordLoginEnabled()).toBe(true);
      process.env.PASSWORD_LOGIN = 'false';
      mockQueryOne.mockResolvedValue(null);
      expect(await passwordLoginEnabled()).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('with OIDC_* variables', () => {
  beforeEach(() => {
    process.env.OIDC_ISSUER_URL = 'https://env.example';
    process.env.OIDC_GROUP_ROLE_MAP = 'noc=operator,net=admin';
    process.env.OIDC_CLIENT_SECRET = 'from-env';
  });

  it('GET lists the env-managed fields, with their effective values', async () => {
    const res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.body.env_managed).toEqual(['issuer_url', 'client_secret', 'group_role_map']);
    expect(res.body.env_variables).toEqual({
      issuer_url: 'OIDC_ISSUER_URL', client_secret: 'OIDC_CLIENT_SECRET', group_role_map: 'OIDC_GROUP_ROLE_MAP',
    });
    expect(res.body).toMatchObject({ issuer_url: 'https://env.example', client_id: 'db', group_role_map: { noc: 'operator', net: 'admin' }, has_secret: true });
    expect(JSON.stringify(res.body)).not.toContain('from-env');
  });

  it.each([
    [{ issuer_url: 'https://other.example' }, "issuer_url is set by the OIDC_ISSUER_URL environment variable and can't be changed here."],
    [{ group_role_map: { noc: 'viewer', net: 'admin' } }, "group_role_map is set by the OIDC_GROUP_ROLE_MAP environment variable and can't be changed here."],
    [{ client_id: 'ok', client_secret: 'new' }, "client_secret is set by the OIDC_CLIENT_SECRET environment variable and can't be changed here."],
    [{ client_secret: '' }, "client_secret is set by the OIDC_CLIENT_SECRET environment variable and can't be changed here."],
  ])('PUT %j → 409 and saves nothing', async (body, error) => {
    const res = await putConfig(body);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error });
    expect(inserts()).toHaveLength(0);
    expect(mockReset).not.toHaveBeenCalled();
  });

  it('names the _FILE variable when the secret comes from a file', async () => {
    delete process.env.OIDC_CLIENT_SECRET;
    process.env.OIDC_CLIENT_SECRET_FILE = __filename;
    const get = await getConfig();
    expect(get.status).toBe(200);
    expect(get.body.env_variables).toEqual({
      issuer_url: 'OIDC_ISSUER_URL', client_secret: 'OIDC_CLIENT_SECRET_FILE', group_role_map: 'OIDC_GROUP_ROLE_MAP',
    });
    const res = await putConfig({ client_secret: 'new' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "client_secret is set by the OIDC_CLIENT_SECRET_FILE environment variable and can't be changed here." });
  });

  it('PUT accepts the whole form echoed back, and stores only the other fields', async () => {
    const form = (await getConfig()).body;
    const res = await putConfig({ ...form, group_role_map: { net: 'admin', noc: 'operator' }, client_id: 'changed' });
    expect(res.status).toBe(200);
    const row = writtenRow();
    expect(row.client_id).toBe('changed');
    expect(row.issuer_url).toBe('https://db.example');
    expect(row.group_role_map).toEqual({});
    expect(row.client_secret_encrypted).toBe(stored.client_secret_encrypted);
    expect(form.env_variables).toBeDefined();
    expect('env_managed' in row).toBe(false);
    expect('env_variables' in row).toBe(false);
    expect(JSON.stringify(mockQuery.mock.calls)).not.toContain('from-env');
    expect(res.body).toMatchObject({
      issuer_url: 'https://env.example', client_id: 'changed', env_managed: ['issuer_url', 'client_secret', 'group_role_map'],
      env_variables: { issuer_url: 'OIDC_ISSUER_URL', client_secret: 'OIDC_CLIENT_SECRET', group_role_map: 'OIDC_GROUP_ROLE_MAP' },
    });
  });

  it('keeps the lockout guard on the fields the environment leaves alone', async () => {
    me = { auth_provider: 'oidc', oidc_issuer: 'https://env.example', has_password: false };
    const res = await putConfig({ enabled: false, issuer_url: 'https://env.example' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/turning SSO off would lock you out/);
    expect(inserts()).toHaveLength(0);
  });

  it('refuses an SSO-only admin turning off SSO the environment turns on', async () => {
    me = { auth_provider: 'oidc', oidc_issuer: 'https://env.example', has_password: false };
    process.env.OIDC_ENABLED = 'true';
    const res = await putConfig({ enabled: false });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "enabled is set by the OIDC_ENABLED environment variable and can't be changed here." });
    expect(inserts()).toHaveLength(0);
  });

  it('lets an operator read the config, without the secret, but not change it', async () => {
    currentUser = operator;
    const get = await getConfig();
    expect(get.status).toBe(200);
    expect(get.body.has_secret).toBe(true);
    expect(get.body.env_managed).toEqual(['issuer_url', 'client_secret', 'group_role_map']);
    expect(JSON.stringify(get.body)).not.toContain('from-env');
    const put = await putConfig({ button_label: 'x' });
    expect(put.status).toBe(403);
    expect(put.body).toEqual({ error: 'Admin access required' });
    expect(inserts()).toHaveLength(0);
  });
});

describe('every field from the environment', () => {
  const SECRET = 'S3CRET-ENV';
  beforeEach(() => {
    clearOidcEnv();
    stored = { ...stored, issuer_url: 'https://db.example/', allowed_email_domains: ['x.com'] };
    Object.assign(process.env, {
      OIDC_ENABLED: 'YES', OIDC_ISSUER_URL: ' https://env.example/realms/x ', OIDC_CLIENT_ID: ' cid ', OIDC_CLIENT_SECRET: SECRET,
      OIDC_SCOPES: 'openid email', OIDC_USERNAME_CLAIM: 'u', OIDC_EMAIL_CLAIM: 'e', OIDC_GROUPS_CLAIM: 'g',
      OIDC_GROUP_ROLE_MAP: ' zeta = Operator , a=b=viewer,10=Admin,', OIDC_DEFAULT_ROLE: 'Viewer', OIDC_AUTO_PROVISION: 'Off',
      OIDC_LINK_BY_VERIFIED_EMAIL: '1', OIDC_ALLOWED_EMAIL_DOMAINS: ' example.com , corp.example.com ,', OIDC_BUTTON_LABEL: 'Go',
      OIDC_PUBLIC_BASE_URL: 'https://mgr.example',
    });
  });

  /** What the settings page sends back: the map and domains rebuilt from its form state. */
  function pagePayload(form: Record<string, unknown>): Record<string, unknown> {
    const group_role_map: Record<string, string> = {};
    for (const [group, role] of Object.entries(form.group_role_map as Record<string, string>)) {
      if (group.trim()) group_role_map[group.trim()] = role;
    }
    const allowed_email_domains = (form.allowed_email_domains as string[]).join(', ').split(',').map((d) => d.trim()).filter(Boolean);
    const payload: Record<string, unknown> = { ...form, group_role_map, allowed_email_domains };
    delete payload.redirect_uri;
    delete payload.has_secret;
    delete payload.env_managed;
    delete payload.env_variables;
    return payload;
  }

  it('round-trips the settings page form, writing no value from the environment', async () => {
    const get = await getConfig();
    expect(get.status).toBe(200);
    expect(get.body.env_managed).toHaveLength(15);
    expect(get.body).toMatchObject({
      enabled: true, issuer_url: 'https://env.example/realms/x', client_id: 'cid', default_role: 'viewer',
      group_role_map: { zeta: 'operator', 'a=b': 'viewer', 10: 'admin' }, auto_provision: false,
      allowed_email_domains: ['example.com', 'corp.example.com'], has_secret: true,
    });

    const put = await putConfig(pagePayload(get.body));
    expect(put.status).toBe(200);
    expect(put.body.env_managed).toHaveLength(15);
    expect(Object.keys(put.body.env_variables)).toEqual(put.body.env_managed);
    expect(put.body.env_variables.client_secret).toBe('OIDC_CLIENT_SECRET');
    expect(writtenRow()).toEqual({ ...DEFAULT_OIDC_CONFIG, ...stored });
    for (const text of [JSON.stringify(get.body), JSON.stringify(put.body), JSON.stringify(mockQuery.mock.calls)]) {
      expect(text).not.toContain(SECRET);
    }
  });

  it.each([
    ['OIDC_ENABLED', 'true', { enabled: false }, 'enabled'],
    ['OIDC_CLIENT_ID', 'a', { client_id: 'b' }, 'client_id'],
    ['OIDC_SCOPES', 'openid', { scopes: 'openid email' }, 'scopes'],
    ['OIDC_DEFAULT_ROLE', 'viewer', { default_role: 'operator' }, 'default_role'],
    ['OIDC_ALLOWED_EMAIL_DOMAINS', 'a.com', { allowed_email_domains: ['a.com', 'b.com'] }, 'allowed_email_domains'],
    ['OIDC_GROUP_ROLE_MAP', 'n=admin', { group_role_map: {} }, 'group_role_map'],
    ['OIDC_PUBLIC_BASE_URL', 'https://p', { public_base_url: '' }, 'public_base_url'],
    ['OIDC_AUTO_PROVISION', 'false', { auto_provision: true }, 'auto_provision'],
    ['OIDC_BUTTON_LABEL', 'x', { button_label: 'y' }, 'button_label'],
  ])('%s=%s refuses %j with 409', async (variable, value, body, field) => {
    clearOidcEnv();
    process.env[variable] = value;
    const res = await putConfig(body);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: `${field} is set by the ${variable} environment variable and can't be changed here.` });
    expect(inserts()).toHaveLength(0);
    expect(mockReset).not.toHaveBeenCalled();
  });
});

// A secret file that goes away after start doesn't take the page down.
describe('a secret file removed after start', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-oidc-route-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('still serves GET /config', async () => {
    const file = path.join(dir, 'secret');
    fs.writeFileSync(file, 'good\n');
    process.env.OIDC_CLIENT_SECRET_FILE = file;
    expect((await getConfig()).status).toBe(200);
    fs.rmSync(file);
    const res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ has_secret: true, env_managed: ['client_secret'], env_variables: { client_secret: 'OIDC_CLIENT_SECRET_FILE' } });
  });
});
