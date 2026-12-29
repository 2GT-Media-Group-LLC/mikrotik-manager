/**
 * The device lock over real HTTP connections, including ones the client drops
 * while the change is still running (Discussion #85).
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import express, { type NextFunction, type Request, type Response } from 'express';

const store = new Map<string, string>();
jest.mock('../../../config/redis', () => ({
  redis: {
    set: jest.fn(async (k: string, v: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx === 'NX' && store.has(k)) return null;
      store.set(k, v);
      return 'OK';
    }),
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    ttl: jest.fn(async () => 100),
    eval: jest.fn(async (_s: string, _n: number, k: string, token: string) => (store.get(k) === token ? Number(store.delete(k)) : 0)),
  },
}));

import { deviceIdFromPath, deviceLockKey, deviceWriteLock, detachHeldLock, heldLockToken, restoreHeldLock } from '../deviceLock';

const KEY = deviceLockKey(8);
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

let server: http.Server;
let finishWork: () => void;
let started: Promise<void>;
let reallyDone: (() => void) | undefined;

beforeEach(async () => {
  store.clear();
  let markStarted!: () => void;
  started = new Promise((r) => { markStarted = r; });
  const app = express();
  app.use(deviceWriteLock(deviceIdFromPath));
  // Works like a guarded change: hands the lock back to the request, then answers.
  app.put('/:id/firewall', async (_req, res) => {
    const token = heldLockToken(8)!;
    await new Promise<void>((r) => { finishWork = r; markStarted(); });
    await restoreHeldLock(8, token);
    res.json({ message: 'Rule updated' });
  });
  app.put('/:id/fails', async () => {
    await new Promise<void>((r) => { finishWork = r; markStarted(); });
    throw new Error('the device refused');
  });
  app.put('/:id/quick', (_req, res) => { res.json({ message: 'ok' }); });
  app.put('/:id/background', async (_req, res) => {
    reallyDone = detachHeldLock(8);
    await new Promise<void>((r) => { finishWork = r; markStarted(); });
    res.json({ message: 'started' });
  });
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => { res.status(500).json({ error: err.message }); });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
afterEach(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));

function put(path: string): { req: http.ClientRequest; status: Promise<number | 'dropped'> } {
  const req = http.request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, method: 'PUT', path });
  const status = new Promise<number | 'dropped'>((resolve) => {
    req.on('response', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    req.on('error', () => resolve('dropped'));
  });
  req.end();
  return { req, status };
}

it('holds the lock while a change runs and releases it with the answer', async () => {
  const first = put('/8/firewall');
  await started;
  expect(await put('/8/quick').status).toBe(409);
  finishWork();
  expect(await first.status).toBe(200);
  await tick();
  expect(store.has(KEY)).toBe(false);
  expect(await put('/8/quick').status).toBe(200);
});

it('keeps the lock when the client gives up, until the change is really over', async () => {
  const first = put('/8/firewall');
  await started;
  first.req.destroy();
  expect(await first.status).toBe('dropped');
  await tick();
  expect(store.has(KEY)).toBe(true);
  expect(await put('/8/quick').status).toBe(409);
  finishWork();
  await tick();
  expect(store.has(KEY)).toBe(false);
  expect(await put('/8/quick').status).toBe(200);
});

it('releases it when a change fails after the client gave up', async () => {
  const first = put('/8/fails');
  await started;
  first.req.destroy();
  await first.status;
  await tick();
  expect(store.has(KEY)).toBe(true);
  finishWork();
  await tick();
  expect(store.has(KEY)).toBe(false);
});

it('leaves the lock with background work, whether or not the client waits', async () => {
  const first = put('/8/background');
  await started;
  first.req.destroy();
  await first.status;
  finishWork();
  await tick();
  expect(store.has(KEY)).toBe(true);
  reallyDone!();
  await tick();
  expect(store.has(KEY)).toBe(false);
});

it("doesn't take the lock back for a request that has let go of it", async () => {
  await restoreHeldLock(8, 'a-token-from-a-finished-request');
  expect(store.has(KEY)).toBe(false);
});
