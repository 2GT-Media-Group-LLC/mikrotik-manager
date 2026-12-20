jest.mock('../../config/database');
jest.mock('../mikrotik/RouterOSClient', () => {
  const actual = jest.requireActual('../mikrotik/RouterOSClient');
  return { ...actual, RouterOSClient: jest.fn() };
});
jest.mock('../../utils/crypto', () => ({ encrypt: (s: string) => `enc(${s})`, decrypt: (s: string) => s.replace(/^enc\((.*)\)$/, '$1') }));
jest.mock('../changeGuard/deviceLock', () => ({ tryDeviceLock: jest.fn(async () => () => {}) }));
jest.mock('../mikrotik/sessionPool', () => ({ dropSessions: jest.fn() }));

import { query } from '../../config/database';
import { RouterOSClient, RouterOSTrapError } from '../mikrotik/RouterOSClient';
import { tryDeviceLock } from '../changeGuard/deviceLock';
import { changeDevicePasswords, recoverPendingPasswords } from '../devicePassword';

const row = (over: Record<string, unknown> = {}) => ({
  id: 1, name: 'r1', ip_address: '10.0.0.1', api_port: 8728, api_tls: null, ssh_only: false, jump_host_id: null,
  ssh_username: null, ssh_password_encrypted: 'enc(old)', api_username: 'mtm', api_password_encrypted: 'enc(old)',
  api_password_pending_encrypted: null, ...over,
});

/** A pretend RouterOS: one user's password, and switches for what goes wrong. */
let dev: { password: string; refuseSet?: boolean; newLoginBroken?: boolean; keys?: number; replyLost?: boolean; unreachableAfter?: boolean };
const sql = () => (query as jest.Mock).mock.calls.map(([s, p]: [string, unknown[]]) => [s.replace(/\s+/g, ' ').trim(), p]);
const updates = () => sql().filter(([s]) => /^UPDATE devices/.test(s as string));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as never);
  dev = { password: 'old' };
  (RouterOSClient as unknown as jest.Mock).mockImplementation((_h: string, _p: number, _u: string, pass: string) => ({
    connect: jest.fn(async () => {
      if (dev.unreachableAfter && dev.password !== 'old') throw new Error('connect ETIMEDOUT');
      if (pass !== dev.password || (dev.newLoginBroken && pass !== 'old')) throw new Error('invalid user name or password (6)');
    }),
    execute: jest.fn(async (cmd: string, params: Record<string, string>) => {
      if (cmd === '/password') {
        if (dev.refuseSet) throw new RouterOSTrapError('not enough permissions (9)');
        if (params['old-password'] !== dev.password) throw new RouterOSTrapError('old password does not match');
        dev.password = params['new-password'];
        // The device took it; the answer never came back.
        if (dev.replyLost) throw new Error('Read timeout waiting for API response');
        return [];
      }
      if (cmd === '/user/print' && dev.replyLost) throw new Error('Not connected');
      if (cmd === '/user/ssh-keys/print') return Array.from({ length: dev.keys ?? 0 }, () => ({}));
      if (cmd === '/user/print') return [];
      return [{ name: 'r1' }];
    }),
    disconnect: jest.fn(),
  }));
});
afterEach(() => jest.restoreAllMocks());

const select = (rows: unknown[]) => (query as jest.Mock).mockImplementation(async (s: string) => (/^\s*SELECT/.test(s) ? rows : []));

it('changes it on the device, checks a new login, then saves it (SSH too when the same user)', async () => {
  select([row()]);
  const [r] = await changeDevicePasswords([1], 'n3w-pass');
  expect(r).toMatchObject({ ok: true });
  expect(dev.password).toBe('n3w-pass');
  const u = updates();
  // Pending first, before the device is touched; then the saved login.
  expect(u[0][0]).toMatch(/api_password_pending_encrypted = \$2/);
  expect(u[0][1]).toEqual([1, 'enc(n3w-pass)']);
  expect(u[1][0]).toMatch(/api_password_encrypted = \$2, api_password_pending_encrypted = NULL/);
  expect(u[1][1]).toEqual([1, 'enc(n3w-pass)', true]);
  expect(r.notes).toContain('The SSH login is the same user and was updated too.');
});

it('leaves a different SSH user alone, and says an SSH key keeps working', async () => {
  select([row({ ssh_username: 'backup', ssh_password_encrypted: 'enc(other)' })]);
  dev.keys = 1;
  const [r] = await changeDevicePasswords([1], 'n3w-pass');
  expect(r.ok).toBe(true);
  expect(updates()[1][1]).toEqual([1, 'enc(n3w-pass)', false]);
  expect(r.notes?.join(' ')).toMatch(/backup\) is a different user/);
  expect(r.notes?.join(' ')).toMatch(/SSH key/);
});

it('puts the old password back when the new one does not log in', async () => {
  select([row()]);
  dev.newLoginBroken = true;
  const [r] = await changeDevicePasswords([1], 'n3w-pass');
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/old password was put back/);
  expect(dev.password).toBe('old');
  // Pending set, then cleared; the login was never saved.
  expect(updates().some(([s]) => /api_password_encrypted = \$2/.test(s as string))).toBe(false);
  expect(updates().at(-1)![0]).toMatch(/api_password_pending_encrypted = NULL/);
});

it('reports a refusal from RouterOS and changes nothing', async () => {
  select([row()]);
  dev.refuseSet = true;
  const [r] = await changeDevicePasswords([1], 'n3w-pass');
  expect(r).toMatchObject({ ok: false });
  expect(r.error).toMatch(/isn't allowed to change its password/);
  expect(dev.password).toBe('old');
});

it('refuses the same password, SSH-only devices and a busy device without logging in', async () => {
  select([row()]);
  expect((await changeDevicePasswords([1], 'old'))[0].error).toMatch(/same as the current/);
  select([row({ ssh_only: true })]);
  expect((await changeDevicePasswords([1], 'n3w-pass'))[0].error).toMatch(/SSH only/);
  select([row()]);
  (tryDeviceLock as jest.Mock).mockResolvedValueOnce(null);
  expect((await changeDevicePasswords([1], 'n3w-pass'))[0].error).toMatch(/in progress/);
  expect(RouterOSClient).not.toHaveBeenCalled();
});

describe('recoverPendingPasswords', () => {
  it('saves the pending password when only it logs in', async () => {
    select([row({ api_password_pending_encrypted: 'enc(n3w)' })]);
    dev.password = 'n3w';
    await recoverPendingPasswords();
    expect(updates()[0][0]).toMatch(/SET api_password_encrypted = api_password_pending_encrypted/);
  });
  it('drops the pending password when the stored one still works', async () => {
    select([row({ api_password_pending_encrypted: 'enc(n3w)' })]);
    await recoverPendingPasswords();
    expect(updates()[0][0]).toMatch(/SET api_password_pending_encrypted = NULL/);
  });
});

describe('an unanswered change', () => {
  it('saves the new password when the device took it and only the answer was lost', async () => {
    select([row()]);
    dev.replyLost = true;
    const [r] = await changeDevicePasswords([1], 'n3w-pass');
    expect(dev.password).toBe('n3w-pass');
    expect(r.ok).toBe(true);
    expect(r.notes?.join(' ')).toMatch(/didn't answer the change .*logging in with the new password works/);
    const u = updates();
    expect(u[u.length - 1][0]).toMatch(/api_password_encrypted = \$2, api_password_pending_encrypted = NULL/);
    expect(u[u.length - 1][1]).toEqual([1, 'enc(n3w-pass)', true]);
  });

  it('keeps the pending password when neither logs in yet, and says so truthfully', async () => {
    select([row()]);
    dev.replyLost = true;
    dev.unreachableAfter = true;
    const [r] = await changeDevicePasswords([1], 'n3w-pass');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/neither password logs in right now.*checks again every few minutes/);
    expect(r.error).not.toMatch(/refused/);
    // Pending set and never cleared; the login never overwritten.
    const u = updates();
    expect(u).toHaveLength(1);
    expect(u[0][0]).toMatch(/api_password_pending_encrypted = \$2/);
  });

  it('a refusal from RouterOS still clears the pending password', async () => {
    select([row()]);
    dev.refuseSet = true;
    const [r] = await changeDevicePasswords([1], 'n3w-pass');
    expect(r.error).toMatch(/RouterOS refused/);
    expect(updates()[1][0]).toMatch(/api_password_pending_encrypted = NULL WHERE id/);
  });

  it('recovery leaves a device whose change is in progress to that change', async () => {
    select([row({ api_password_pending_encrypted: 'enc(n3w-pass)' })]);
    jest.mocked(tryDeviceLock).mockResolvedValueOnce(null);
    await recoverPendingPasswords();
    expect(RouterOSClient).not.toHaveBeenCalled();
    expect(updates()).toHaveLength(0);
  });
});
