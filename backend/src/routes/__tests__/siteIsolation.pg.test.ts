/**
 * Site-scoped accounts stay in their own sites, against a real Postgres
 * (GHSA-j9x4-qwcj-p8v8).
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 *
 * Each request is one from the advisory: an id written so that the site check
 * and the handler used to read it differently ("20" in a list, 0x14, +5, 5x),
 * a second site check lifting the role, and security-check mutes that weren't
 * scoped at all. Site A is the account's (operator); B is not, or viewer.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    // The account the test names, with the role the real middleware would
    // give it on a request that names no site: its highest.
    // A site-scoped account with no site chosen covers its own sites, as the
    // real middleware sets it.
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        const roles = Object.values(user.siteRoles);
        user.role = roles.includes('admin') ? 'admin' : roles.includes('operator') ? 'operator' : 'viewer';
        if (req.siteId == null) req.siteId = Object.keys(user.siteRoles).map(Number);
      }
      req.user = user;
      next();
    },
  };
});
// No Redis here: every write succeeds (so device write locks are taken) and
// every read finds nothing.
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready'
      : () => Promise.resolve(prop === 'set' ? 'OK' : null)),
  });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('site-scoped accounts stay in their sites (GHSA-j9x4-qwcj-p8v8)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-isolation-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;

  const operatorInA = () => ({ userId: 1, username: 'op', role: 'operator', siteRoles: { [id.A]: 'operator' } });
  const operatorAViewerB = () => ({ userId: 1, username: 'op', role: 'operator', siteRoles: { [id.A]: 'operator', [id.B]: 'viewer' } });
  const fleetAdmin = () => ({ userId: 2, username: 'admin', role: 'admin' });

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_isolation';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-isolation-key-0123456789abcdef0123456';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/devices', require('../devices').default);
    app.use('/api/backups', require('../backups').default);
    app.use('/api/firmware', require('../firmware').default);
    app.use('/api/wireless', require('../wireless').default);
    app.use('/api/network-services', require('../networkServices').default);
    app.use('/api/user-manager', require('../userManager').default);
    app.use('/api/commands', require('../commands').default);
    app.use('/api/tags', require('../tags').default);
    app.use('/api/metrics', require('../metrics').default);
    app.use('/api/command-templates', require('../commandTemplates').default);
    app.use('/api/port-tags', require('../portTags').default);
    app.use('/api/client-isolation', require('../clientIsolation').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, site: number) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ($1, $2, 'u', 'x', 'router', $3, 'offline') RETURNING id`, [n, `192.0.2.${site}`, site]);
    id.devA = await device('in-A', id.A);
    id.devB = await device('in-B', id.B);
    id.backupA = await one(`INSERT INTO backups (device_id, filename, file_path) VALUES ($1, 'a.rsc', '/nonexistent/a.rsc') RETURNING id`, [id.devA]);
    id.backupB = await one(`INSERT INTO backups (device_id, filename, file_path) VALUES ($1, 'b.rsc', '/nonexistent/b.rsc') RETURNING id`, [id.devB]);
    id.rolloutB = await one(`INSERT INTO firmware_rollouts (name) VALUES ('B rollout') RETURNING id`);
    await db.query(`INSERT INTO firmware_rollout_devices (rollout_id, device_id) VALUES ($1, $2)`, [id.rolloutB, id.devB]);
    id.tag = await one(`INSERT INTO tags (name) VALUES ('t') RETURNING id`);
    id.template = await one(`INSERT INTO command_templates (name, command) VALUES ('t', '/system identity print') RETURNING id`);
    id.fleetMute = await one(`INSERT INTO security_check_suppressions (check_id, device_id) VALUES ('ssh-enabled', NULL) RETURNING id`);
    id.muteB = await one(`INSERT INTO security_check_suppressions (check_id, device_id) VALUES ('ssh-enabled', $1) RETURNING id`, [id.devB]);
  });

  afterAll(async () => { await db?.pool?.end?.(); });
  beforeEach(() => { currentUser = operatorInA(); });

  const hex = (n: number) => `0x${n.toString(16)}`;

  it('commands: what devices printed is for operators and admins, not viewers or read tokens', async () => {
    const run = await one(`INSERT INTO command_runs (name, command, status) VALUES ('wifi', '/interface/wifi/security/print', 'completed') RETURNING id`);
    await db.query(
      `INSERT INTO command_run_devices (run_id, device_id, status, output) VALUES ($1, $2, 'success', 'passphrase=hunter2-wifi-key')`,
      [run, id.devA]);
    const read = async () => {
      const detail = await request(app).get(`/api/commands/runs/${run}`);
      const csv = await request(app).get(`/api/commands/runs/${run}/export`);
      return { status: detail.status, output: detail.body.devices?.[0]?.output, hidden: !!detail.body.output_hidden, csvHasKey: csv.text.includes('hunter2') };
    };

    for (const viewer of [
      { userId: 4, username: 'v', role: 'viewer' },                                  // fleet viewer
      { userId: 5, username: 't', role: 'viewer', tokenAuth: true },                 // read token
      { userId: 6, username: 'sv', role: 'viewer', siteRoles: { [id.A]: 'viewer' } }, // viewer in A
    ]) {
      currentUser = viewer;
      const r = await read();
      expect(r).toEqual({ status: 200, output: null, hidden: true, csvHasKey: false });
    }
    for (const allowed of [operatorInA(), fleetAdmin(), { userId: 3, username: 'fop', role: 'operator' }]) {
      currentUser = allowed;
      const r = await read();
      expect(r).toEqual({ status: 200, output: 'passphrase=hunter2-wifi-key', hidden: false, csvHasKey: true });
    }
  });

  it('commands: what was typed, and a name made from it, is hidden where the output is', async () => {
    const secret = 'synthetic-private-secret';
    const typed = `/user set review password=${secret}\n/log info "done"`;
    const run = await one(`INSERT INTO command_runs (name, command, status) VALUES ($1, $2, 'failed') RETURNING id`, [typed.slice(0, 120), typed]);
    const mixed = await one(`INSERT INTO command_runs (name, command, status) VALUES ('Nightly', $1, 'completed') RETURNING id`, [typed]);
    await db.query(
      `INSERT INTO command_run_devices (run_id, device_id, status, error) VALUES ($1, $2, 'failed', $3)`,
      [run, id.devA, `bad command name review (line 1 column 11) password=${secret}`]);
    await db.query(
      `INSERT INTO command_run_devices (run_id, device_id, status, error) VALUES ($1, $2, 'success', NULL), ($1, $3, 'success', NULL)`,
      [mixed, id.devA, id.devB]);
    const sched = await one(
      `INSERT INTO command_schedules (name, command, device_ids, kind, run_at, next_run_at, created_by_user_id)
       VALUES ($1, $2, $3, 'once', NOW() + INTERVAL '1 day', NOW() + INTERVAL '1 day', 1) RETURNING id`,
      [typed.split('\n')[0], typed, [id.devA]]);
    const leaks = async (runId: number) => {
      const list = await request(app).get('/api/commands/runs');
      const detail = await request(app).get(`/api/commands/runs/${runId}`);
      const csv = await request(app).get(`/api/commands/runs/${runId}/export`);
      const schedules = await request(app).get('/api/commands/schedules');
      const listed = (list.body as { id: number }[]).find((r) => r.id === runId);
      return {
        status: [list.status, detail.status, csv.status],
        listed: !!listed,
        leaks: [JSON.stringify(listed ?? {}), JSON.stringify(detail.body), csv.text, JSON.stringify(schedules.body)].map((t) => t.includes(secret)),
        name: detail.body.name,
      };
    };

    // Viewers, a read token and a viewer in A: status yes, the secret nowhere.
    for (const viewer of [
      { userId: 4, username: 'v', role: 'viewer' },
      { userId: 5, username: 't', role: 'viewer', tokenAuth: true },
      { userId: 6, username: 'sv', role: 'viewer', siteRoles: { [id.A]: 'viewer' } },
    ]) {
      currentUser = viewer;
      const r = await leaks(run);
      expect(r).toEqual({ status: [200, 200, 200], listed: true, leaks: [false, false, false, false], name: `Command run #${run}` });
    }
    // Operator in A, viewer in B: a run that also reached B is hidden; its own name stays.
    currentUser = { userId: 7, username: 'mix', role: 'operator', siteRoles: { [id.A]: 'operator', [id.B]: 'viewer' } };
    const m = await leaks(mixed);
    expect(m.listed).toBe(true);
    expect(m.leaks.slice(0, 3)).toEqual([false, false, false]);
    expect(m.name).toBe('Nightly');
    // Operators and admins see it all, as before.
    for (const allowed of [operatorInA(), fleetAdmin()]) {
      currentUser = allowed;
      const r = await leaks(run);
      expect(r.leaks.slice(0, 3)).toEqual([true, true, true]);
    }
    await db.query(`DELETE FROM command_schedules WHERE id = $1`, [sched]);
    await db.query(`DELETE FROM command_runs WHERE id = ANY($1::int[])`, [[run, mixed]]);
  });

  it('commands: running is for admins (#411)', async () => {
    const run = await request(app).post('/api/commands/runs').send({ command: '/system identity print', device_ids: [id.devA], start: false });
    expect(run.status).toBe(403);
  });

  it('commands: a device id sent as a string is still checked', async () => {
    // A site admin, so the site check is what answers, not the role (#411).
    currentUser = { userId: 1, username: 'sa', role: 'admin', siteRoles: { [id.A]: 'admin' } };
    for (const ids of [[String(id.devB)], [id.devB], [` ${id.devB}`], [`+${id.devB}`]]) {
      const run = await request(app).post('/api/commands/runs').send({ command: '/system identity print', device_ids: ids, start: false });
      expect([run.status, ids]).toEqual([404, ids]);
      const preview = await request(app).post('/api/commands/preview').send({ command: '/system identity print', device_ids: ids });
      expect([preview.status, ids]).toEqual([404, ids]);
    }
    const runs = await db.query(`SELECT 1 FROM command_run_devices WHERE device_id = $1`, [id.devB]);
    expect(runs).toHaveLength(0);
  });

  it('commands: a fleet account can still name devices by number or digit string', async () => {
    currentUser = fleetAdmin();
    const res = await request(app).post('/api/commands/preview').send({ command: '/system identity print', device_ids: [String(id.devA), id.devB] });
    expect(res.status).toBe(200);
    const bad = await request(app).post('/api/commands/preview').send({ command: '/system identity print', device_ids: [hex(id.devA)] });
    expect(bad.status).toBe(400);
  });

  it('network services: a hex ?deviceId= is refused, not read as 0', async () => {
    const res = await request(app).get(`/api/network-services/wireguard?deviceId=${hex(id.devB)}`);
    expect(res.status).toBe(400);
    const both = await request(app).post('/api/network-services/wireguard').query({ deviceId: id.devA }).send({ deviceId: id.devB });
    expect(both.status).toBe(400);
  });

  it('wireless: ?deviceId= for a device in A does not lift the role on a device in B', async () => {
    currentUser = operatorAViewerB();
    const res = await request(app).put(`/api/wireless/${id.devB}/interfaces/wlan1?deviceId=${id.devA}`).send({ ssid: 'x' });
    expect(res.status).toBe(403);
  });

  it('backups: a signed id is not found', async () => {
    for (const p of [`/api/backups/+${id.backupB}/download`, `/api/backups/+${id.backupB}/content`, `/api/backups/${id.backupB}/download`]) {
      const res = await request(app).get(p);
      expect([res.status, p]).toEqual([404, p]);
    }
    expect((await request(app).post(`/api/backups/+${id.backupB}/restore`)).status).toBe(404);
  });

  it('firmware: a suffixed rollout id is not found', async () => {
    for (const p of [`/api/firmware/rollouts/${id.rolloutB}x`, `/api/firmware/rollouts/${id.rolloutB}`]) {
      expect([(await request(app).get(p)).status, p]).toEqual([404, p]);
    }
    expect((await request(app).post(`/api/firmware/rollouts/${id.rolloutB}x/start`)).status).toBe(404);
    expect((await request(app).post(`/api/firmware/rollouts/${id.rolloutB}x/cancel`)).status).toBe(404);
    const status = await db.query<{ status: string }>(`SELECT status FROM firmware_rollouts WHERE id = $1`, [id.rolloutB]);
    expect(status[0].status).toBe('pending');
  });

  it('User Manager: a hex or signed device id is refused', async () => {
    for (const p of [`/api/user-manager/${hex(id.devB)}`, `/api/user-manager/+${id.devB}`]) {
      const res = await request(app).get(p);
      expect([[400, 404].includes(res.status), p]).toEqual([true, p]);
    }
  });

  it('bandwidth test: the target is checked like the device it runs from (GHSA-5jc2-p9wg-hm93)', async () => {
    const { RouterOSClient } = require('../../services/mikrotik/RouterOSClient') as typeof import('../../services/mikrotik/RouterOSClient');
    const connect = jest.spyOn(RouterOSClient.prototype, 'connect').mockRejectedValue(new Error('no router here'));
    const { encrypt } = require('../../utils/crypto') as typeof import('../../utils/crypto');
    await db.query(`UPDATE devices SET api_password_encrypted = $1`, [encrypt('pw')]);
    const btest = (target: unknown) => request(app).post(`/api/devices/${id.devA}/tools/btest`).send({ target_device_id: target, duration: 1 });
    try {
      // Another site's device, however its id is written, and one only seen as a viewer.
      for (const user of [operatorInA(), operatorAViewerB()]) {
        currentUser = user;
        for (const target of [id.devB, String(id.devB), `+${id.devB}`, ` ${id.devB}`, hex(id.devB), [id.devB]]) {
          const res = await btest(target);
          expect([res.status, res.body.error, JSON.stringify(target)]).toEqual([404, 'Target device not found', JSON.stringify(target)]);
        }
      }
      expect(connect).not.toHaveBeenCalled();
      // One in a site the account operates, and any for a fleet account, gets as far as the router.
      currentUser = operatorInA();
      expect((await btest(id.devA)).body.error).toBe('no router here');
      currentUser = fleetAdmin();
      expect((await btest(id.devB)).body.error).toBe('no router here');
    } finally {
      connect.mockRestore();
      await db.query(`UPDATE devices SET api_password_encrypted = 'x'`);
    }
  });

  it('tags: a malformed tag id or device list is refused', async () => {
    expect((await request(app).post(`/api/tags/+${id.tag}/devices`).send({ deviceIds: [id.devB] })).status).toBe(404);
    expect((await request(app).post(`/api/tags/${id.tag}/devices`).send({ deviceIds: [hex(id.devB)] })).status).toBe(404);
    expect((await request(app).post(`/api/tags/${id.tag}/devices`).send({ deviceIds: [id.devB] })).status).toBe(404);
    expect(await db.query(`SELECT 1 FROM device_tags WHERE device_id = $1`, [id.devB])).toHaveLength(0);
  });

  it('security-check mutes are scoped to the account\'s sites', async () => {
    const fleetWide = await request(app).post('/api/devices/security/suppressions').send({ check_id: 'api-enabled', device_id: null });
    expect(fleetWide.status).toBe(403);
    const foreign = await request(app).post('/api/devices/security/suppressions').send({ check_id: 'api-enabled', device_id: id.devB });
    expect(foreign.status).toBe(404);
    const own = await request(app).post('/api/devices/security/suppressions').send({ check_id: 'api-enabled', device_id: id.devA });
    expect(own.status).toBe(201);

    expect((await request(app).delete(`/api/devices/security/suppressions/${id.fleetMute}`)).status).toBe(404);
    expect((await request(app).delete(`/api/devices/security/suppressions/${id.muteB}`)).status).toBe(404);
    expect(await db.query(`SELECT 1 FROM security_check_suppressions WHERE id = ANY($1::int[])`, [[id.fleetMute, id.muteB]])).toHaveLength(2);

    const list = await request(app).get('/api/devices/security/suppressions');
    const devices = (list.body as Array<{ device_id: number | null }>).map((r) => r.device_id);
    expect(devices).not.toContain(id.devB);
    expect(devices).toContain(id.devA);

    currentUser = fleetAdmin();
    expect((await request(app).post('/api/devices/security/suppressions').send({ check_id: 'api-enabled', device_id: null })).status).toBe(201);
    expect((await request(app).post('/api/devices/security/suppressions').send({ check_id: 'x', device_id: '0x1' })).status).toBe(400);
  });

  // GHSA-4rjj-7mfg-vrpg: Express routes other casings and a trailing slash to
  // the same handlers, so the site checks must read them the same way.
  it('path spellings: other casings and a trailing slash are checked like the plain path', async () => {
    const before = await db.query<{ update_channel: string | null }>(`SELECT update_channel FROM devices WHERE id = $1`, [id.devB]);
    for (const p of ['/api/firmware/channel/', '/api/firmware/CHANNEL']) {
      const res = await request(app).put(p).send({ deviceIds: [id.devB], channel: 'testing' });
      expect([res.status, p]).toEqual([404, p]);
    }
    expect(await db.query(`SELECT update_channel FROM devices WHERE id = $1`, [id.devB])).toEqual(before);
    for (const p of ['/api/firmware/rollouts/', '/api/firmware/ROLLOUTS']) {
      const res = await request(app).post(p).send({ name: 'x', devices: [{ device_id: id.devB, wave: 1 }] });
      expect([res.status, p]).toEqual([404, p]);
    }
    for (const p of [`/api/firmware/ROLLOUTS/${id.rolloutB}/start`, `/api/firmware/rollouts/${id.rolloutB}/START/`]) {
      expect([(await request(app).post(p)).status, p]).toEqual([404, p]);
    }
    expect((await db.query<{ status: string }>(`SELECT status FROM firmware_rollouts WHERE id = $1`, [id.rolloutB]))[0].status).toBe('pending');
    expect((await request(app).post(`/api/tags/${id.tag}/DEVICES`).send({ deviceIds: [id.devB] })).status).toBe(404);
    expect((await request(app).post(`/api/tags/${id.tag}/devices/`).send({ deviceIds: [id.devB] })).status).toBe(404);
    expect(await db.query(`SELECT 1 FROM device_tags WHERE device_id = $1`, [id.devB])).toHaveLength(0);
    expect((await request(app).get(`/api/metrics/DEVICE/${id.devB}/resources`)).status).toBe(404);
    expect((await request(app).get(`/api/backups/${id.backupA}/DIFF/${id.backupB}`)).status).toBe(404);
  });

  // GHSA-fv5m-vfmw-8h9v: a command template can run as a router's admin login.
  it('command templates: only fleet admins write them', async () => {
    currentUser = { userId: 3, username: 'fop', role: 'operator' };
    expect((await request(app).post('/api/command-templates').send({ name: 'x', command: '/user print' })).status).toBe(403);
    expect((await request(app).put(`/api/command-templates/${id.template}`).send({ command: '/user add name=x group=full' })).status).toBe(403);
    expect((await request(app).delete(`/api/command-templates/${id.template}`)).status).toBe(403);
    currentUser = { userId: 1, username: 'sa', role: 'admin', siteRoles: { [id.A]: 'admin' } };
    expect((await request(app).post('/api/command-templates').send({ name: 'x', command: '/user print' })).status).toBe(403);
    expect((await db.query<{ command: string }>(`SELECT command FROM command_templates WHERE id = $1`, [id.template]))[0].command).toBe('/system identity print');
    currentUser = fleetAdmin();
    expect((await request(app).post('/api/command-templates').send({ name: 'mine', command: '/system identity print' })).status).toBe(201);
  });

  it('firmware: a post-upgrade command needs admin on every device in the rollout', async () => {
    const body = (devices: number[]) => ({ name: 'p', post_template_id: id.template, devices: devices.map((d) => ({ device_id: d, wave: 1 })) });
    currentUser = { userId: 3, username: 'fop', role: 'operator' };
    expect((await request(app).post('/api/firmware/rollouts').send(body([id.devA]))).status).toBe(403);
    currentUser = operatorInA();
    expect((await request(app).post('/api/firmware/rollouts').send(body([id.devA]))).status).toBe(403);
    currentUser = { userId: 1, username: 'sa', role: 'admin', siteRoles: { [id.A]: 'admin', [id.B]: 'operator' } };
    expect((await request(app).post('/api/firmware/rollouts').send(body([id.devA, id.devB]))).status).toBe(403);
    expect(await db.query(`SELECT 1 FROM firmware_rollouts WHERE post_command IS NOT NULL`)).toHaveLength(0);
  });

  it('port tags and isolation settings are shared, so only fleet accounts change them', async () => {
    const tag = await one(`INSERT INTO port_tags (name, color) VALUES ('cameras', '#3b82f6') RETURNING id`);
    await db.query(`INSERT INTO port_tag_assignments (tag_id, device_id, interface) VALUES ($1, $2, 'ether2'), ($1, $3, 'ether3')`,
      [tag, id.devA, id.devB]);
    const assignments = async () => (await db.query(`SELECT device_id FROM port_tag_assignments WHERE tag_id = $1 ORDER BY device_id`, [tag])).length;

    // An admin or operator of site A only: refused, and nothing changes on B's ports.
    for (const scoped of [operatorInA(), { userId: 7, username: 'sa', role: 'admin', siteRoles: { [id.A]: 'admin' } }]) {
      currentUser = scoped;
      expect((await request(app).delete(`/api/port-tags/${tag}`)).status).toBe(403);
      expect((await request(app).put(`/api/port-tags/${tag}`).send({ name: 'renamed' })).status).toBe(403);
      expect((await request(app).put(`/api/client-isolation/tags/${tag}`).send({ on: true, horizon: '1' })).status).toBe(403);
      expect((await request(app).put('/api/client-isolation/vlans/30').send({ on: true, horizon: '1' })).status).toBe(403);
      expect((await request(app).delete('/api/client-isolation/vlans/30')).status).toBe(403);
      expect(await assignments()).toBe(2);
      // Its counts cover only its own devices.
      const list = await request(app).get('/api/port-tags');
      expect(list.body.tags.find((t: { id: number }) => t.id === tag).ports).toBe(1);
      // Adding a tag of its own is still fine.
      expect((await request(app).post('/api/port-tags').send({ name: `own-${scoped.userId}` })).status).toBe(201);
    }
    const row = (await db.query<{ name: string; isolation_on: boolean }>(`SELECT name, isolation_on FROM port_tags WHERE id = $1`, [tag]))[0]!;
    expect(row).toEqual({ name: 'cameras', isolation_on: false });

    // A fleet operator can change the shared settings; a fleet admin can delete.
    currentUser = { userId: 3, username: 'fop', role: 'operator' };
    expect((await request(app).get('/api/port-tags')).body.tags.find((t: { id: number }) => t.id === tag).ports).toBe(2);
    expect((await request(app).put(`/api/client-isolation/tags/${tag}`).send({ on: true, horizon: '1' })).status).toBe(200);
    expect((await request(app).put(`/api/port-tags/${tag}`).send({ name: 'cams' })).status).toBe(200);
    currentUser = fleetAdmin();
    expect((await request(app).delete(`/api/port-tags/${tag}`)).status).toBe(204);
    expect(await assignments()).toBe(0);
  });
});
