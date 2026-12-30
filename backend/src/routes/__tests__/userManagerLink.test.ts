/**
 * Linking a switch's 802.1X to User Manager writes one shared secret on two
 * devices. However the change ends, both have the same one: a mismatch stops
 * every 802.1X login on the switch.
 */
jest.mock('../../config/database');
jest.mock('../../middleware/site', () => ({ activeSite: () => null }));
jest.mock('../../middleware/auth', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { requireAuth: pass, requireWrite: pass, requireSiteAdmin: pass, isSiteScoped: () => false };
});
jest.mock('../../utils/siteAccess', () => ({
  ...jest.requireActual('../../utils/siteAccess'),
  deviceSiteAccess: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

type Row = Record<string, string>;
const UM = { id: 1, name: 'um', ip_address: '192.0.2.1', user_manager: true };
const SW = { id: 2, name: 'sw', ip_address: '192.0.2.2' };

// The two devices, as far as this change touches them.
const um = { routers: [] as Row[], fail: {} as Record<string, { error: Error; written?: boolean }>, down: false };
const sw = { radius: [] as Row[], fail: null as Error | null, written: false, down: false, unreadable: false };

const umRun = async (cmd: string, p: Row = {}): Promise<Row[]> => {
  if (cmd === '/user-manager/router/print') return um.routers.map((r) => ({ ...r }));
  const f = um.fail[cmd];
  if (!f || f.written) {
    if (cmd === '/user-manager/router/add') um.routers.push({ '.id': '*9', ...p });
    else {
      const i = um.routers.findIndex((r) => r['.id'] === p.numbers);
      if (cmd === '/user-manager/router/remove') um.routers.splice(i, 1);
      else um.routers[i] = { ...um.routers[i], 'shared-secret': p['shared-secret'] };
    }
  }
  if (f) { delete um.fail[cmd]; throw f.error; }
  return [];
};
const swWrite = (row: Row) => {
  if (!sw.fail || sw.written) sw.radius = [{ ...sw.radius[0], '.id': '*1', ...row }];
  if (sw.fail) throw sw.fail;
};
jest.mock('../../services/mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn((d: { id: number }) => ({
    connect: async () => { if (d.id === 1 ? um.down : sw.down) throw new Error('Connection timeout'); },
    disconnect: () => undefined,
    commandRunner: () => ({ execute: d.id === 1 ? umRun : async () => {
      if (sw.unreadable) throw new Error('Read timeout');
      return sw.radius.map((r) => ({ ...r }));
    } }),
    setMenuItem: async (_m: string, _id: string, f: Row) => swWrite(f),
    addMenuItem: async (_m: string, f: Row) => swWrite(f),
  })),
}));

/** How Change Guard ends the change; the switch is put back when it reverts. */
let guard: 'stands' | 'unreachable' | 'reverts' | 'lost' = 'stands';
/** A binary restore brings everything back; script mode leaves secrets as they are (scriptRestore.ts). */
let mode: 'binary' | 'script' = 'binary';
jest.mock('../../services/changeGuard/guardedRoute', () => {
  const actual = jest.requireActual('../../services/changeGuard/guardedRoute');
  const { DeviceCollector } = jest.requireMock('../../services/mikrotik/DeviceCollector');
  const { isPartialApply } = jest.requireActual('../../services/changeGuard/partialApply');
  return {
    GuardedRefusal: actual.GuardedRefusal,
    withGuardedChange: async (
      id: number, _req: unknown, res: { status: (n: number) => typeof res; json: (b: unknown) => void }, _meta: unknown,
      fn: (c: unknown) => Promise<object>, _after: unknown,
      opts: { afterReverting?: (i: { mayHaveFired: boolean; mode: string }) => Promise<object> } = {},
    ) => {
      if (guard === 'unreachable') return res.status(500).json({ error: 'Connection timeout' });
      const before = sw.radius.map((r) => ({ ...r }));
      const revert = async () => {
        const secret = sw.radius[0]?.secret;
        sw.radius = before.map((r) => (mode === 'script' ? { ...r, secret } : r));
        return (await opts.afterReverting?.({ mayHaveFired: false, mode })) ?? {};
      };
      try {
        const result = await fn(new DeviceCollector({ id }));
        return res.json({ ...result, ...(guard === 'reverts' ? await revert() : {}) });
      } catch (e) {
        if (e instanceof actual.GuardedRefusal) return res.status((e as { status: number }).status).json((e as { body: object }).body);
        // Out of reach after the write: there is no result, only what afterReverting says.
        if (guard === 'lost') return res.json(await revert());
        if (isPartialApply(e)) await revert();
        return res.status(500).json({ error: (e as Error).message });
      }
    },
  };
});

import request from 'supertest';
import express from 'express';
import routes from '../userManager';
import { queryOne } from '../../config/database';
import { RouterOSTrapError } from '../../services/mikrotik/RouterOSClient';

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as express.Request & { user?: unknown }).user = { userId: 1, username: 'u', role: 'admin' } as never; next(); });
app.use('/', routes);
const link = () => request(app).post('/1/link-dot1x').send({ device_id: 2 });
const umSecret = () => um.routers[0]?.['shared-secret'];
const trap = (m: string) => new RouterOSTrapError(m);

beforeEach(() => {
  jest.mocked(queryOne).mockImplementation((async (_s: string, [id]: number[]) => (id === 1 ? UM : id === 2 ? SW : null)) as never);
  Object.assign(um, { routers: [{ '.id': '*5', name: 'sw', address: '192.0.2.2', 'shared-secret': 'old' }], fail: {}, down: false });
  Object.assign(sw, { radius: [{ '.id': '*1', address: '192.0.2.1', service: 'login', secret: 'old' }], fail: null, written: false, down: false, unreadable: false });
  guard = 'stands';
  mode = 'binary';
});

describe('a switch that takes the new secret', () => {
  it('gets the same one as User Manager, in the entries already there', async () => {
    const res = await link();
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/secret changed in/);
    expect(umSecret()).not.toBe('old');
    expect(sw.radius).toEqual([expect.objectContaining({ secret: umSecret(), service: 'login,dot1x' })]);
    expect(um.routers).toHaveLength(1);
  });

  it('is added on both ends when neither knows the other', async () => {
    um.routers = [];
    sw.radius = [];
    const res = await link();
    expect(res.body.message).toMatch(/added to/);
    expect(um.routers).toEqual([expect.objectContaining({ name: 'sw', address: '192.0.2.2' })]);
    expect(sw.radius).toEqual([expect.objectContaining({ address: '192.0.2.1', service: 'dot1x', secret: umSecret() })]);
  });
});

describe('a switch that does not take or keep it', () => {
  it('leaves User Manager alone when it cannot be reached', async () => {
    guard = 'unreachable';
    expect((await link()).status).toBe(500);
    expect(umSecret()).toBe('old');
  });

  it('writes nothing when its RADIUS servers cannot be read, rather than adding a second one', async () => {
    sw.unreadable = true;
    expect((await link()).status).toBe(500);
    expect(umSecret()).toBe('old');
    expect(sw.radius).toEqual([expect.objectContaining({ secret: 'old', service: 'login' })]);
  });

  it('puts User Manager back when it refuses', async () => {
    sw.fail = trap('failure: not allowed');
    const res = await link();
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('failure: not allowed');
    expect([umSecret(), sw.radius[0].secret]).toEqual(['old', 'old']);
  });

  it('puts User Manager back when it stops answering after the write', async () => {
    Object.assign(sw, { fail: new Error('Read timeout'), written: true });
    await link();
    expect([umSecret(), sw.radius[0].secret]).toEqual(['old', 'old']);
  });

  it('puts User Manager back when Change Guard puts the switch back', async () => {
    guard = 'reverts';
    const res = await link();
    expect(res.body.message).toMatch(/earlier secret again/);
    expect([umSecret(), sw.radius[0].secret]).toEqual(['old', 'old']);
  });

  it('leaves the new secret on both when the revert does not cover secrets', async () => {
    guard = 'reverts';
    mode = 'script';
    const res = await link();
    expect(res.body.message).toMatch(/both keep the new one/);
    expect(umSecret()).not.toBe('old');
    expect(umSecret()).toBe(sw.radius[0].secret);
  });

  describe('when it does not confirm the secret and the revert does not cover secrets', () => {
    beforeEach(() => { mode = 'script'; });

    it.each([[true, 'reverts'], [false, 'reverts'], [true, 'lost'], [false, 'lost']] as const)('asks it which one it has (written: %s, %s)', async (written, how) => {
      guard = how;
      Object.assign(sw, { fail: new Error('Read timeout'), written });
      const res = await link();
      expect(umSecret()).toBe(sw.radius[0].secret);
      expect(umSecret() === 'old').toBe(!written);
      if (how === 'lost') expect(res.body.message).toMatch(written ? /both keep the new one/ : /earlier secret again/);
    });

    it('says to link them again when it does not answer', async () => {
      guard = 'lost';
      Object.assign(sw, { fail: new Error('Read timeout'), down: true });
      expect((await link()).body).toEqual({ undo_failed: true, message: expect.stringMatching(/couldn’t make sure.*Connection timeout.*Link them again/) });
    });

    it('does not take asterisks for another secret', async () => {
      guard = 'lost';
      sw.radius[0].secret = '*****';
      sw.fail = new Error('Read timeout');
      expect((await link()).body).toEqual({ undo_failed: true, message: expect.stringMatching(/its secret could not be read.*Link them again/) });
    });
  });

  it('says so when User Manager cannot be put back', async () => {
    guard = 'reverts';
    um.routers[0]['shared-secret'] = '*****';
    const res = await link();
    expect(res.body).toMatchObject({ undo_failed: true, message: expect.stringMatching(/earlier secret could not be read.*Link them again/) });
  });

  it.each(['binary', 'script'] as const)('takes a new entry off User Manager again (%s)', async (m) => {
    um.routers = [];
    sw.radius = [];
    mode = m;
    guard = 'reverts';
    await link();
    expect(um.routers).toEqual([]);
  });

  it('never writes back the asterisks a login without the sensitive policy reads', async () => {
    um.routers[0]['shared-secret'] = '*****';
    sw.fail = trap('failure: not allowed');
    expect((await link()).body.error).toMatch(/failure: not allowed.*um already has the new secret for sw.*link them again/);
    expect(umSecret()).not.toBe('*****');
  });
});

describe('User Manager failing', () => {
  it('writes nothing when it cannot be reached', async () => {
    um.down = true;
    expect((await link()).status).toBe(502);
    expect(sw.radius[0].secret).toBe('old');
  });

  it('leaves the switch alone when it refuses', async () => {
    um.fail['/user-manager/router/set'] = { error: trap('failure: not allowed') };
    const res = await link();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('um refused: failure: not allowed');
    expect([umSecret(), sw.radius[0].secret]).toEqual(['old', 'old']);
  });

  it('is put back when it took the secret but did not answer', async () => {
    um.fail['/user-manager/router/set'] = { error: new Error('Read timeout'), written: true };
    expect((await link()).status).toBe(502);
    expect([umSecret(), sw.radius[0].secret]).toEqual(['old', 'old']);
  });
});
