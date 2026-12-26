/**
 * What an SSH command printed, and whether it finished, against a real ssh2
 * server on the loopback. An export cut short used to be saved as a good
 * backup, and a restore cut short read as "nothing was changed".
 */
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
process.env.BACKUPS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-ssh-'));
jest.mock('../../config/database', () => ({ query: jest.fn().mockResolvedValue([]), queryOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../utils/crypto', () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
jest.mock('../jumpHosts', () => ({ sshRoute: jest.fn().mockResolvedValue({}) }));
jest.mock('../sshHostCheck', () => ({ sshHostCheck: () => ({}), explainSshError: (e: Error) => e }));

import type { AddressInfo } from 'net';
import { Client, Server, utils, type Connection, type ServerChannel } from 'ssh2';
import { MAX_SSH_OUTPUT, SshCutOffError, readToEnd } from '../sshOutput';
import { BackupService } from '../BackupService';
import { looksLikeFailure, runSshCommand } from '../sshExec';

type Behaviour = (stream: ServerChannel, conn: Connection, command: string) => void;
let behave: Behaviour;
let server: Server;
let port: number;
const open = new Set<Connection>();

beforeAll(async () => {
  const key = utils.generateKeyPairSync('ed25519');
  server = new Server({ hostKeys: [key.private] }, (conn) => {
    open.add(conn);
    conn.on('error', () => undefined);
    conn.on('close', () => open.delete(conn));
    conn.on('authentication', (ctx) => ctx.accept());
    conn.on('ready', () => conn.on('session', (accept) => {
      const session = accept();
      session.on('exec', (ok, _no, info) => behave(ok(), conn, info.command));
      session.on('sftp', (ok) => {
        const sftp = ok();
        sftp.on('OPEN', (id) => sftp.handle(id, Buffer.from('h')));
        sftp.on('WRITE', (id) => sftp.status(id, 0));
        sftp.on('FSETSTAT', (id) => sftp.status(id, 0));
        sftp.on('CLOSE', (id) => sftp.status(id, 0));
      });
    }));
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { for (const c of open) c.end(); server.close(); });

/** The device closing the connection under a running command: a clean end, no error. */
const hangUp = (conn: Connection) => (conn as unknown as { _sock: { end: () => void } })._sock.end();
const finish: Behaviour = (s) => { s.write('all of it\r\n'); s.exit(0); s.end(); };
const cut: Behaviour = (s, conn) => { s.write('half of'); setTimeout(() => hangUp(conn), 30); };

const run = (opts = {}) => new Promise<string>((resolve, reject) => {
  const c = new Client();
  c.on('ready', () => c.exec('x', (e, s) => (e ? reject(e) : readToEnd(c, s, opts).then(resolve, reject).finally(() => c.end()))));
  c.on('error', reject);
  c.connect({ host: '127.0.0.1', port, username: 'u', password: 'p' });
});
const device = () => ({
  id: 1, name: 'r', ip_address: '127.0.0.1', ssh_port: port, api_username: 'u', api_password_encrypted: 'p',
  ssh_username: null, ssh_password_encrypted: null, jump_host_id: null,
});

describe('readToEnd', () => {
  it('gives what a finished command printed, stderr too', async () => {
    behave = (s) => { s.write('out '); s.stderr.write('err'); s.exit(1); s.end(); };
    expect(await run()).toMatch(/out/);
    behave = finish;
    expect(await run()).toBe('all of it\r\n');
  });

  it('fails when the connection closes under the command', async () => {
    behave = cut;
    await expect(run()).rejects.toBeInstanceOf(SshCutOffError);
    behave = (_s, conn) => hangUp(conn);
    await expect(run()).rejects.toBeInstanceOf(SshCutOffError);
  });

  it('gives what was printed when the command takes the connection with it', async () => {
    behave = cut;
    expect(await run({ cutOffIsFine: true })).toBe('half of');
  });

  it('accepts a device that sends no exit status, as long as the connection is up', async () => {
    behave = (s) => { s.write('old one'); s.end(); };
    expect(await run()).toBe('old one');
  });

  it('stops reading a device that never stops sending', async () => {
    behave = (s) => { s.write(Buffer.alloc(200_000, 'x')); };
    await expect(run({ max: 100_000 })).rejects.toThrow(/sent more than/);
    expect(MAX_SSH_OUTPUT).toBeLessThan(2 ** 29); // what a Node string can hold
  });
});

describe('what uses it', () => {
  type Private = { sshExport: (d: unknown, p: number, u: string, a: unknown) => Promise<string>; sshImport: (d: unknown, c: string) => Promise<unknown> };
  const svc = () => new BackupService() as unknown as Private;

  it('does not take half an export for a backup', async () => {
    behave = cut;
    await expect(svc().sshExport(device(), port, 'u', { password: 'p' })).rejects.toBeInstanceOf(SshCutOffError);
    behave = finish;
    expect(await svc().sshExport(device(), port, 'u', { password: 'p' })).toBe('all of it\r\n');
  });

  it('keeps the automatic undo when a restore is cut off, or gets no answer', async () => {
    for (const b of [cut, ((s) => { s.exit(0); s.end(); }) as Behaviour]) {
      behave = b;
      await expect(svc().sshImport(device(), '/system identity set name=x\n')).rejects.toMatchObject({ partialApply: true });
    }
    behave = (s) => { s.write('Script file loaded and executed successfully\r\n'); s.exit(0); s.end(); };
    expect(await svc().sshImport(device(), '/system identity set name=x\n')).toMatchObject({ status: 'applied' });
  });

  it('still takes a reboot, which drops the connection, as run', async () => {
    behave = cut;
    expect((await runSshCommand(device() as never, '/system reboot')).output).toBe('half of');
  });

  it('spots a failure on any line, quickly', () => {
    expect(looksLikeFailure('ok\r\n  syntax error (line 1)')).toBe(true);
    expect(looksLikeFailure('the word failure: in a line')).toBe(false);
    const t = Date.now();
    looksLikeFailure('\n'.repeat(500_000));
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
