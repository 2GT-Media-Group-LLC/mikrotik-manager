/**
 * A UniFi console's saved API key goes only to the address it was saved for
 *: a test or edit to a new address, or with the certificate check
 * turned off, needs the key typed again, before anything is sent.
 */
const user: Record<string, unknown> = { userId: 2, username: 'sa', role: 'admin', siteRoles: { 10: 'admin' } };
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => { req.user = user; req.siteId = [10]; next(); },
  };
});
jest.mock('../../config/database');
jest.mock('../../utils/crypto', () => ({ encrypt: (s: string) => `enc(${s})`, decrypt: (s: string) => s.replace(/^enc\((.*)\)$/, '$1') }));
const mockSent: { url: string; key: string; tlsVerify: boolean }[] = [];
jest.mock('../../services/unifi', () => {
  const actual = jest.requireActual('../../services/unifi');
  return {
    ...actual,
    readConsoleInfo: jest.fn(async (c: { url: string; key: string; tlsVerify: boolean }) => { mockSent.push(c); return { version: '9.0', sites: [{ id: 'default', name: 'Default' }] }; }),
    runConsole: jest.fn(async () => undefined),
  };
});

import request from 'supertest';
import express from 'express';
import { query, queryOne } from '../../config/database';

const SAVED_KEY = 'savedKeyFromAnotherAdmin0123';
const stored = { id: 4, site_id: 10, name: 'HQ', url: 'https://192.0.2.5', key_encrypted: `enc(${SAVED_KEY})`, tls_verify: true, enabled: true, unifi_site_id: 'default', site_name: 'HQ' };

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  app.use('/api/unifi', require('../unifi').default);
});
beforeEach(() => {
  mockSent.length = 0;
  jest.mocked(queryOne).mockReset();
  jest.mocked(query).mockReset();
  jest.mocked(queryOne).mockImplementation((async (sql: string) => (/FROM unifi_consoles c/.test(sql) ? stored : /UPDATE unifi_consoles/.test(sql) ? stored : null)) as never);
  jest.mocked(query).mockImplementation((async () => []) as never);
});

const test = (body: Record<string, unknown>) => request(app).post('/api/unifi/consoles/test').send({ id: 4, ...body });

describe('UniFi console key', () => {
  it.each([
    ['another host', { url: 'https://198.51.100.9' }],
    ['another port', { url: 'https://192.0.2.5:8443' }],
    ['the certificate check turned off', { tls_verify: false }],
  ])('refuses to send the saved key to %s', async (_n, body) => {
    const res = await test(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/enter the API key again/);
    expect(mockSent).toEqual([]);
  });

  it('keeps the saved key for the same address, however it is written', async () => {
    expect((await test({ url: '192.0.2.5' })).status).toBe(200);
    expect((await test({ url: 'https://192.0.2.5/' })).status).toBe(200);
    expect(mockSent.map((c) => c.key)).toEqual([SAVED_KEY, SAVED_KEY]);
  });

  it('uses a key typed again for the new address', async () => {
    const res = await test({ url: 'https://198.51.100.9', key: 'freshKeyTypedForNewHost0123' });
    expect(res.status).toBe(200);
    expect(mockSent).toEqual([{ url: 'https://198.51.100.9', key: 'freshKeyTypedForNewHost0123', tlsVerify: true }]);
  });

  it('refuses an edit that moves the console without the key, before reading it', async () => {
    const res = await request(app).put('/api/unifi/consoles/4').send({ url: 'https://198.51.100.9' });
    expect(res.status).toBe(400);
    expect(mockSent).toEqual([]);
  });
});
