/**
 * Sign-in security that holds while Redis is down, and a pending
 * second-factor login that dies with the account change that should end it
 *, against a real Postgres. Redis here refuses every call.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
jest.mock('../../config/redis', () => {
  const down = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'end' : () => Promise.reject(new Error('ECONNREFUSED'))),
  });
  return { redis: down(), limiterRedis: () => down(), createRedisConnection: () => down() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';
import bcrypt from 'bcryptjs';
import * as OTPAuth from 'otpauth';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('sign-in state without Redis and pending logins', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  let sessionState: typeof import('../../utils/sessionState');
  let totpGuard: typeof import('../../utils/totpGuard');
  let auth: typeof import('../../middleware/auth');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-auth-'));
  const SECRET = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({ secret: SECRET, digits: 6, period: 30 });
  let userId = 0;
  let ip = 0;
  const from = () => `198.51.100.${(ip++ % 250) + 1}`;

  const login = () => request(app).post('/api/auth/login').set('X-Forwarded-For', from()).send({ username: 'carol', password: 'Correct-Horse-9' });
  const verify = (token: string, code = totp.generate()) => request(app).post('/api/auth/totp/verify').set('X-Forwarded-For', from()).send({ totp_token: token, code });
  const fresh = async () => {
    await db.query(`UPDATE users SET totp_failures = 0, totp_failures_until = NULL, totp_last_step = NULL WHERE id = $1`, [userId]);
  };

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_auth_state';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-auth-state-key-0123456789abcdef01234';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    sessionState = require('../../utils/sessionState');
    totpGuard = require('../../utils/totpGuard');
    auth = require('../../middleware/auth');

    app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use('/api/auth', require('../auth').default);

    userId = (await db.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, role, totp_enabled, totp_secret, session_version)
       VALUES ('carol', $1, 'admin', TRUE, $2, 1) RETURNING id`, [await bcrypt.hash('Correct-Horse-9', 4), SECRET.base32]))[0].id;
  });
  afterAll(async () => { await db?.pool?.end?.(); });

  it('signs in with password and code while Redis is down', async () => {
    await fresh();
    const step1 = await login();
    expect(step1.body.requires_totp).toBe(true);
    const step2 = await verify(step1.body.totp_token);
    expect(step2.status).toBe(200);
    expect(step2.body.token).toEqual(expect.any(String));
  });

  it('a code that signed in is refused a second time, Redis or not', async () => {
    await fresh();
    const code = totp.generate();
    expect((await verify((await login()).body.totp_token, code)).status).toBe(200);
    const again = await verify((await login()).body.totp_token, code);
    expect(again.status).toBe(401);
    expect(again.body.error).toMatch(/already been used/);
  });

  it('locks the account after too many wrong codes, Redis or not', async () => {
    await fresh();
    for (let i = 0; i < totpGuard.TOTP_MAX_FAILURES; i++) await totpGuard.recordTotpFailure(userId);
    expect(await totpGuard.totpLockedOut(userId)).toBe(true);
    const r = await verify((await login()).body.totp_token);
    expect(r.status).toBe(429);
    // The quarter hour over, it opens again.
    await db.query(`UPDATE users SET totp_failures_until = NOW() - INTERVAL '1 second' WHERE id = $1`, [userId]);
    expect(await totpGuard.totpLockedOut(userId)).toBe(false);
  });

  it('a logged-out session stays refused while Redis is down, here and after a cache miss', async () => {
    const payload = { userId, username: 'carol', role: 'admin', sv: 1, jti: 'logged-out-1', exp: Math.floor(Date.now() / 1000) + 3600 };
    expect(await sessionState.validateSession(payload)).not.toBeNull();
    await sessionState.revokeSessionToken(payload);
    expect(await sessionState.validateSession(payload)).toBeNull();
    sessionState.forgetSessionAccount(userId);
    expect(await sessionState.validateSession(payload)).toBeNull();
    // Another session of the same account is unaffected.
    expect(await sessionState.validateSession({ ...payload, jti: 'still-in' })).not.toBeNull();
  });

  it.each([
    ['the password is reset', `UPDATE users SET session_version = session_version + 1 WHERE username = 'carol'`],
    ['every session is ended', `UPDATE users SET session_version = session_version + 1 WHERE username = 'carol'`],
    ['two-factor is enrolled again', `UPDATE users SET totp_secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' WHERE username = 'carol'`],
  ])('a pending login dies when %s', async (_n, change) => {
    await fresh();
    const before = await db.query<{ session_version: number; totp_secret: string }>(`SELECT session_version, totp_secret FROM users WHERE id = $1`, [userId]);
    const token = (await login()).body.totp_token as string;
    await db.query(change);
    sessionState.forgetSessionAccount(userId);
    const r = await verify(token);
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/Sign in again/);
    await db.query(`UPDATE users SET session_version = $2, totp_secret = $3 WHERE id = $1`, [userId, before[0].session_version, before[0].totp_secret]);
  });

  it('refuses a pending login token from before they were bound', async () => {
    await fresh();
    const old = auth.signRawToken({ userId, partial: true }, { expiresIn: '5m' });
    expect((await verify(old)).status).toBe(401);
  });
});
