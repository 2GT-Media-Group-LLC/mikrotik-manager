/**
 * A saved secret belongs to the server it was entered for: changing where a
 * backup destination, an SNMP device, the single sign-on provider or the AI
 * tools' OAuth provider points must not take the saved secret along.
 */
jest.mock('../../config/database');
const mockReadIdentity = jest.fn();
jest.mock('../../services/clientIpSources', () => ({ ...jest.requireActual('../../services/clientIpSources'), readIdentity: (...a: unknown[]) => mockReadIdentity(...a) }));
// Loaded by the routes, and ESM only; nothing here talks to a provider.
jest.mock('openid-client', () => ({}));
jest.mock('../../config/redis', () => ({ redis: {}, limiterRedis: () => ({}) }));
jest.mock('../../middleware/rateLimitRedis', () => ({ rateLimitRedis: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
jest.mock('../../middleware/auth', () => {
  const pass = (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { userId: 1, username: 'a', role: 'admin' }; next(); };
  return {
    ...jest.requireActual('../../middleware/auth'),
    requireAuth: pass, requireAdmin: pass, requireSettingsRead: pass, settingsReadAdminWrite: pass, fleetOnly: pass,
  };
});

import request from 'supertest';
import express from 'express';
import { query, queryOne } from '../../config/database';
import { encrypt } from '../../utils/crypto';
import { sealSecrets, toDestination } from '../../services/platformBackup/service';
import { forgetAiSettings } from '../../services/mcp/settings';
import platformBackup from '../platformBackup';
import oidc from '../oidc';
import ai from '../aiConnections';
import clientIpSources from '../clientIpSources';

const app = express();
app.use(express.json());
app.use('/pb', platformBackup);
app.use('/oidc', oidc);
app.use('/ai', ai);
app.use('/snmp', clientIpSources);

let stored: Record<string, unknown> = {};
const saves = () => jest.mocked(query).mock.calls.filter(([sql]) => /UPDATE platform_backup_destinations SET name|INSERT INTO app_settings/.test(String(sql)));

beforeEach(() => {
  forgetAiSettings();
  jest.mocked(query).mockReset().mockImplementation((async (sql: string) =>
    (/FROM platform_backup_destinations/.test(sql) ? [stored] : [])) as never);
  jest.mocked(queryOne).mockReset().mockImplementation((async (sql: string) =>
    (/FROM app_settings/.test(sql) ? { value: stored } : null)) as never);
});

describe('a backup destination', () => {
  const sftp = { host: 'backup.example', port: 22, username: 'mtm', hostKey: 'abc' };
  const dest = (type: string, config: object, secrets: Record<string, string>) => {
    stored = { id: 3, type, name: 'Offsite', enabled: true, keep: 14, config, secret_encrypted: sealSecrets(secrets) };
  };
  const put = (config: object, secrets: object = {}) => request(app).put('/pb/destinations/3').send({ config, secrets });
  /** The destination as it would be read back after the save. */
  const saved = () => {
    const [, params] = saves()[0] as [string, unknown[]];
    return toDestination({ ...stored, config: JSON.parse(params[4] as string), secret_encrypted: params[5] } as never);
  };

  it.each([
    ['host', { ...sftp, host: 'other.example' }], ['port', { ...sftp, port: 2222 }], ['forgotten host key', { ...sftp, hostKey: '' }],
  ])('refuses another %s without the login', async (_what, config) => {
    dest('sftp', sftp, { password: 'old' });
    const res = await put(config, { password: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/enter the password or private key again/);
    expect(saves()).toHaveLength(0);
  });
  it('takes nothing saved along when a new login is typed', async () => {
    dest('sftp', sftp, { password: 'old', passphrase: 'older' });
    await put({ ...sftp, host: 'other.example' }, { privateKey: 'new-key' }).expect(200);
    expect(saved().secrets).toEqual({ privateKey: 'new-key' });
    expect(saved().config.hostKey).toBeNull();
  });
  it('keeps the login for the same server', async () => {
    dest('sftp', sftp, { password: 'old' });
    await put({ ...sftp, directory: 'elsewhere' }, { password: '' }).expect(200);
    expect(saved().secrets).toEqual({ password: 'old' });
  });
  it('wants the secret key again for another S3 endpoint', async () => {
    dest('s3', { endpoint: 'https://s3.example', bucket: 'b' }, { secretAccessKey: 'old' });
    expect((await put({ endpoint: 'https://other.example' })).body.error).toMatch(/enter the secret key again/);
    await put({ endpoint: 'https://other.example' }, { secretAccessKey: 'new' }).expect(200);
    expect(saved().secrets).toEqual({ secretAccessKey: 'new' });
  });
});

describe('single sign-on', () => {
  beforeEach(() => { stored = { enabled: true, issuer_url: 'https://id.example/', client_id: 'mtm', client_secret_encrypted: encrypt('old') }; });
  const put = (body: object) => request(app).put('/oidc/config').send(body);
  it('refuses another issuer without the client secret, and clearing it first is no way round', async () => {
    expect((await put({ issuer_url: 'https://other.example' })).body.error).toMatch(/issuer changed/);
    expect(saves()).toHaveLength(0);
    stored.issuer_url = '';
    expect((await put({ issuer_url: 'https://other.example' })).status).toBe(400);
  });
  it('saves it with the secret typed, or cleared for a public client', async () => {
    await put({ issuer_url: 'https://other.example', client_secret: 'new' }).expect(200);
    await put({ issuer_url: 'https://other.example', client_secret: '' }).expect(200);
  });
  it('keeps the secret for the same issuer, with or without its slash', async () => {
    await put({ issuer_url: 'https://id.example', button_label: 'Go' }).expect(200);
    expect(JSON.parse((saves()[0][1] as string[])[1]).client_secret_encrypted).toBe(stored.client_secret_encrypted);
  });
});

describe('single sign-on with the secret in the environment', () => {
  afterEach(() => { delete process.env.OIDC_CLIENT_SECRET; });
  it('keeps the issuer it was set for, and still saves the rest', async () => {
    process.env.OIDC_CLIENT_SECRET = 'from-env';
    stored = { enabled: true, issuer_url: 'https://id.example', client_id: 'mtm', client_secret_encrypted: null };
    const res = await request(app).put('/oidc/config').send({ issuer_url: 'https://other.example' });
    expect([res.status, res.body.error]).toEqual([409, expect.stringContaining('OIDC_ISSUER_URL')]);
    await request(app).put('/oidc/config').send({ issuer_url: 'https://id.example', button_label: 'Go' }).expect(200);
  });
});

describe('an SNMP device', () => {
  const v2c = () => ({ id: 7, site_id: 1, name: null, role: 'other', address: '192.0.2.1', port: 161, version: 'v2c', enabled: false,
    community_encrypted: encrypt('LabFake'), v3_user: null, v3_auth_protocol: null, v3_auth_key_encrypted: null, v3_priv_protocol: null, v3_priv_key_encrypted: null });
  const v3 = () => ({ ...v2c(), version: 'v3', community_encrypted: null, v3_user: 'u', v3_auth_protocol: 'sha', v3_priv_protocol: 'aes',
    v3_auth_key_encrypted: encrypt('LabFakeAuth'), v3_priv_key_encrypted: encrypt('LabFakePriv') });
  const updates = () => jest.mocked(queryOne).mock.calls.filter(([sql]) => /UPDATE client_ip_sources/.test(String(sql)));
  beforeEach(() => {
    mockReadIdentity.mockReset().mockResolvedValue({ name: 'x', description: null });
    jest.mocked(queryOne).mockImplementation((async () => stored) as never);
  });

  it.each([['address', { address: '198.51.100.1' }], ['port', { port: 1161 }]])('sends no saved community to another %s', async (_w, change) => {
    stored = v2c();
    const test = await request(app).post('/snmp/test').send({ id: 7, ...change });
    expect([test.status, test.body.error]).toEqual([400, expect.stringMatching(/enter the SNMP community again/)]);
    expect((await request(app).put('/snmp/7').send(change)).status).toBe(400);
    expect(mockReadIdentity).not.toHaveBeenCalled();
    expect(updates()).toHaveLength(0);
  });
  it('wants both SNMPv3 keys again, not just one', async () => {
    stored = v3();
    expect((await request(app).put('/snmp/7').send({ address: '198.51.100.1', v3_auth_key: 'NewLabAuth' })).body.error).toMatch(/keys again/);
    await request(app).put('/snmp/7').send({ address: '198.51.100.1', v3_auth_key: 'NewLabAuth', v3_priv_key: 'NewLabPriv' }).expect(200);
  });
  it('keeps the community at the same address, and takes a typed one to another', async () => {
    stored = v2c();
    await request(app).post('/snmp/test').send({ id: 7, address: '192.0.2.1' }).expect(200);
    await request(app).post('/snmp/test').send({ id: 7, address: '198.51.100.1', community: 'typed' }).expect(200);
    expect(mockReadIdentity.mock.calls.map(([c]) => c.community)).toEqual(['LabFake', 'typed']);
  });
});

describe('AI connections', () => {
  beforeEach(() => { stored = { oauth_issuer: 'https://id.example', oauth_client_id: 'mtm', oauth_client_secret_encrypted: encrypt('old') }; });
  const put = (body: object) => request(app).put('/ai/config').send(body);
  it('refuses another issuer without the client secret', async () => {
    expect((await put({ oauth_issuer: 'https://other.example' })).body.error).toMatch(/issuer changed/);
    expect((await put({ oauth_issuer: 'https://other.example', oauth_client_secret: '' })).status).toBe(400);
    expect(saves()).toHaveLength(0);
  });
  it('saves it with the secret typed, and other changes without', async () => {
    await put({ oauth_issuer: 'https://other.example', oauth_client_secret: 'new' }).expect(200);
    await put({ oauth_issuer: 'https://id.example', openapi_enabled: true }).expect(200);
  });
});
