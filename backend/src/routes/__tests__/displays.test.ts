// Display pairing (#581): a screen shows a code, an admin approves it, and the
// screen (only the screen) collects a read-only session.
const store = new Map<string, string>();
jest.mock('../../config/redis', () => ({
  redis: {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes('NX') && store.has(k)) return null;
      store.set(k, v);
      return 'OK';
    }),
    getdel: jest.fn(async (k: string) => { const v = store.get(k) ?? null; store.delete(k); return v; }),
    del: jest.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
  },
}));
jest.mock('../../config/database', () => ({ queryOne: jest.fn() }));
jest.mock('../../middleware/rateLimitRedis', () => ({
  rateLimitRedis: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/sessionState', () => ({
  currentSessionVersion: jest.fn(async () => 4),
}));
jest.mock('../../utils/siteRoles', () => ({ loadSiteRoles: jest.fn(async () => null) }));
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  type R = { headers: Record<string, string>; user?: unknown };
  return {
    ...actual,
    // The test says who is calling in a header instead of signing sessions.
    requireAuth: (req: R, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
      const who = req.headers['x-test-user'];
      if (!who) { res.status(401).json({ error: 'No token provided' }); return; }
      req.user = JSON.parse(who);
      next();
    },
  };
});

import request from 'supertest';
import express from 'express';
import displayRoutes, { newPairingCode, normalizePairingCode } from '../displays';
import { queryOne } from '../../config/database';
import { verifyToken } from '../../middleware/auth';

const app = express();
app.use(express.json());
app.use('/api/auth/display', displayRoutes);

const ADMIN = JSON.stringify({ userId: 1, username: 'rich', role: 'admin' });
const viewer = { id: 9, username: 'lobby-tv', role: 'viewer', must_change_password: false, topology_only: false };

beforeEach(() => {
  store.clear();
  jest.mocked(queryOne).mockReset();
});

const start = async () => (await request(app).post('/api/auth/display/start')).body as { code: string; secret: string; expiresIn: number };
const approve = (code: string, userId = 9) =>
  request(app).post('/api/auth/display/approve').set('x-test-user', ADMIN).send({ code, userId });
const poll = (secret: string) => request(app).post('/api/auth/display/poll').send({ secret });

describe('pairing codes', () => {
  it('are 8 easy-to-read characters, typed in any form', () => {
    const code = newPairingCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(normalizePairingCode(code.toLowerCase().replace('-', ' '))).toBe(code);
    expect(normalizePairingCode('ABCD-EF0H')).toBeNull(); // 0 is never in a code
    expect(normalizePairingCode(42)).toBeNull();
  });
});

describe('pairing a display', () => {
  it('waits, is approved by an admin, and hands the screen a read-only session once', async () => {
    const { code, secret, expiresIn } = await start();
    expect(expiresIn).toBe(600);
    expect((await poll(secret)).body).toEqual({ status: 'pending' });

    jest.mocked(queryOne).mockResolvedValue(viewer);
    const ok = await approve(code.toLowerCase());
    expect(ok.status).toBe(200);
    expect(ok.body.message).toMatch(/lobby-tv/);

    const got = await poll(secret);
    expect(got.body).toMatchObject({ status: 'approved', user: { id: 9, role: 'viewer', display: true } });
    expect(verifyToken(got.body.token)).toMatchObject({ userId: 9, role: 'viewer', display: true, sv: 4 });

    // Collected: neither the secret nor the code works again.
    expect((await poll(secret)).status).toBe(410);
    expect((await approve(code)).status).toBe(404);
  });

  it('gives nothing to someone who only saw the code', async () => {
    const { code } = await start();
    jest.mocked(queryOne).mockResolvedValue(viewer);
    await approve(code);
    expect((await poll('not-the-secret')).status).toBe(410);
  });

  it('needs an admin to approve', async () => {
    const { code } = await start();
    const res = await request(app).post('/api/auth/display/approve').send({ code, userId: 9 });
    expect(res.status).toBe(401);
    const op = await request(app).post('/api/auth/display/approve')
      .set('x-test-user', JSON.stringify({ userId: 2, username: 'op', role: 'operator' })).send({ code, userId: 9 });
    expect(op.status).toBe(403);
  });

  it('signs in only as a viewer account that is ready to use', async () => {
    const { code } = await start();
    jest.mocked(queryOne).mockResolvedValueOnce({ ...viewer, role: 'admin' });
    expect((await approve(code)).body.error).toMatch(/viewer account/);
    jest.mocked(queryOne).mockResolvedValueOnce({ ...viewer, must_change_password: true });
    expect((await approve(code)).body.error).toMatch(/change its password/);
    jest.mocked(queryOne).mockResolvedValueOnce(null);
    expect((await approve(code)).status).toBe(404);
  });

  it('says so for a code no display is showing', async () => {
    jest.mocked(queryOne).mockResolvedValue(viewer);
    const res = await approve('ABCD-EFGH');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/No display is waiting/);
    expect((await approve('nope')).status).toBe(400);
  });

  it("won't approve the same screen twice", async () => {
    const { code } = await start();
    jest.mocked(queryOne).mockResolvedValue(viewer);
    await approve(code);
    expect((await approve(code)).status).toBe(409);
  });

  it('gives no session if the account stopped being a viewer before the screen asked', async () => {
    const { code, secret } = await start();
    jest.mocked(queryOne).mockResolvedValueOnce(viewer).mockResolvedValueOnce({ ...viewer, role: 'operator' });
    await approve(code);
    expect((await poll(secret)).status).toBe(410);
  });
});

describe('renewing', () => {
  it('swaps a display session for a fresh one on the current session version', async () => {
    const me = { userId: 9, username: 'lobby-tv', role: 'viewer', display: true, jti: 'old' };
    const res = await request(app).post('/api/auth/display/renew').set('x-test-user', JSON.stringify(me));
    expect(res.status).toBe(200);
    const fresh = verifyToken(res.body.token);
    expect(fresh).toMatchObject({ userId: 9, display: true, sv: 4 });
    expect(fresh.jti).not.toBe('old');
  });

  it('is only for displays', async () => {
    const res = await request(app).post('/api/auth/display/renew').set('x-test-user', ADMIN);
    expect(res.status).toBe(400);
  });
});
