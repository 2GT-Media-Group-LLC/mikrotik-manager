/**
 * Variables in command templates (#655) against a real Postgres: saving a
 * template's definitions, the preview and run filling them in, values kept
 * per device, interfaces checked against the devices, and schedules refusing
 * a command with variables left in.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
const currentUser: Record<string, unknown> = { userId: 1, username: 'boss', role: 'admin' };
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { ...currentUser }; next(); },
  };
});
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready' : () => Promise.resolve(prop === 'set' ? 'OK' : null)),
  });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));

import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

const COMMAND = [
  '/interface vlan add name=vlan-pos vlan-id={{var:vlan_pos}} interface={{var:uplink}}',
  '/ip address add address={{var:pos_gateway}} interface=vlan-pos',
  '/system identity set name="{{var:site_name}}-R2"',
  '/user set admin password="{{secret:admin_pw}}"',
].join('\n');

const VARIABLES = [
  { name: 'vlan_pos', label: 'POS VLAN', type: 'vlan', default: '20' },
  { name: 'uplink', label: 'Uplink', type: 'interface', default: '' },
  { name: 'pos_gateway', label: 'POS gateway', type: 'cidr', default: '' },
  { name: 'site_name', label: 'Site name', type: 'text', default: '' },
  { name: 'unused', label: '', type: 'ip', default: '' },
];

suite('command template variables (#655)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const id: Record<string, number> = {};

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_template_vars';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.ENCRYPTION_KEY = 'e2e-vars-key-0123456789abcdef0123456789abc';
    jest.resetModules();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api/commands', require('../../routes/commands').default);
    app.use('/api/command-templates', require('../../routes/commandTemplates').default);
    const site = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('A') RETURNING id`))[0].id;
    const add = async (n: string) => (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, ssh_username, device_type, site_id, status)
       VALUES ($1, '192.0.2.1', 8728, 'admin', 'x', 'admin', 'router', $2, 'online') RETURNING id`, [n, site]))[0].id;
    id.r1 = await add('r1');
    id.r2 = await add('r2');
    id.fresh = await add('fresh');
    for (const [dev, iface] of [[id.r1, 'ether1'], [id.r1, 'sfp1'], [id.r2, 'ether1']] as const) {
      await db.query(`INSERT INTO interfaces (device_id, name) VALUES ($1, $2)`, [dev, iface]);
    }
    await db.query(`INSERT INTO command_secrets (name, value_encrypted) VALUES ('admin_pw', 'x')`);
  });

  afterAll(async () => { await db?.pool?.end?.(); });

  const values = { uplink: 'ether1', pos_gateway: '192.0.2.1/24', site_name: 'Main Office' };

  it('keeps one definition per variable used, and checks defaults', async () => {
    const bad = await request(app).post('/api/command-templates').send({ name: 'bad', command: COMMAND, variables: [{ name: 'vlan_pos', type: 'vlan', default: '5000' }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Default for vlan_pos/);

    const malformed = await request(app).post('/api/command-templates').send({ name: 'bad', command: 'x={{var:two words}}' });
    expect(malformed.status).toBe(400);

    const r = await request(app).post('/api/command-templates').send({ name: 'Small shop', command: COMMAND, variables: VARIABLES });
    expect(r.status).toBe(201);
    id.t = r.body.id;
    expect(r.body.variables.map((v: { name: string }) => v.name)).toEqual(['vlan_pos', 'uplink', 'pos_gateway', 'site_name']);

    const list = await request(app).get('/api/command-templates');
    expect(list.body[0].variables).toHaveLength(4);
  });

  it('keeps the definitions still used when only the command changes', async () => {
    const shorter = COMMAND.split('\n').filter((l) => !l.includes('pos_gateway')).join('\n');
    const r = await request(app).put(`/api/command-templates/${id.t}`).send({ command: shorter });
    expect(r.status).toBe(200);
    expect(r.body.variables).toEqual(VARIABLES.filter((v) => ['vlan_pos', 'uplink', 'site_name'].includes(v.name)));
    // And back, with the definitions given again.
    const back = await request(app).put(`/api/command-templates/${id.t}`).send({ command: COMMAND, variables: VARIABLES });
    expect(back.body.variables).toHaveLength(4);
  });

  it('previews the commands with their values, secrets still hidden', async () => {
    const r = await request(app).post('/api/commands/preview')
      .send({ command: COMMAND, device_ids: [id.r1], template_id: id.t, variables: values });
    expect(r.status).toBe(200);
    expect(r.body.source).toBe(COMMAND);
    expect(r.body.command).toBe([
      '/interface vlan add name=vlan-pos vlan-id=20 interface=ether1',
      '/ip address add address=192.0.2.1/24 interface=vlan-pos',
      '/system identity set name="Main Office-R2"',
      '/user set admin password="{{secret:admin_pw}}"',
    ].join('\n'));
  });

  it('refuses values that are missing, of the wrong type or would break the command', async () => {
    const preview = (v: Record<string, string>, devices = [id.r1]) => request(app).post('/api/commands/preview')
      .send({ command: COMMAND, device_ids: devices, template_id: id.t, variables: v });
    let r = await preview({ uplink: 'ether1', site_name: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.errors).toEqual({ pos_gateway: 'Needs a value.' });
    expect(r.body.error).toMatch(/POS gateway: Needs a value/);
    r = await preview({ ...values, vlan_pos: '4095' });
    expect(r.body.errors.vlan_pos).toMatch(/VLAN ID/);
    r = await preview({ ...values, site_name: 'x"\n/system reset-configuration' });
    expect(r.body.errors.site_name).toMatch(/Can’t contain/);
    r = await preview({ ...values, uplink: 'ether1 disabled=yes' });
    expect(r.body.errors.uplink).toMatch(/spaces/);
    // An interface the device doesn't have; one whose interfaces aren't known isn't held against it.
    r = await preview({ ...values, uplink: 'sfp1' }, [id.r1, id.r2, id.fresh]);
    expect(r.body.errors.uplink).toBe('r2 has no interface called sfp1.');
    r = await preview({ ...values, uplink: 'ether1' }, [id.r1, id.r2, id.fresh]);
    expect(r.status).toBe(200);
  });

  it('runs the filled-in command, and remembers values for one device only', async () => {
    const r = await request(app).post('/api/commands/runs')
      .send({ command: COMMAND, device_ids: [id.r1], template_id: id.t, variables: values, use_change_guard: true });
    expect(r.status).toBe(201);
    const [run] = await db.query<{ command: string }>(`SELECT command FROM command_runs WHERE id = $1`, [r.body.id]);
    expect(run.command).toContain('vlan-id=20 interface=ether1');
    expect(run.command).toContain('{{secret:admin_pw}}');
    expect(run.command).not.toMatch(/\{\{\s*var:/);

    const kept = await request(app).get(`/api/command-templates/${id.t}/values`).query({ deviceId: id.r1 });
    expect(kept.body.values).toEqual({ vlan_pos: '20', ...values });

    await request(app).post('/api/commands/runs')
      .send({ command: COMMAND, device_ids: [id.r1, id.r2], template_id: id.t, variables: { ...values, site_name: 'Other' } })
      .expect(201);
    expect((await request(app).get(`/api/command-templates/${id.t}/values`).query({ deviceId: id.r2 })).body.values).toBeNull();
    expect((await request(app).get(`/api/command-templates/${id.t}/values`).query({ deviceId: id.r1 })).body.values.site_name).toBe('Main Office');
  });

  it('refuses a run with a variable left unfilled', async () => {
    const r = await request(app).post('/api/commands/runs').send({ command: 'x={{var:nothing}}', device_ids: [id.r1] });
    expect(r.status).toBe(400);
    expect(r.body.errors).toEqual({ nothing: 'Needs a value.' });
  });

  it('refuses to schedule a command with variables', async () => {
    const r = await request(app).post('/api/commands/schedules').send({
      command: COMMAND, device_ids: [id.r1], kind: 'simple', simple: { freq: 'daily', time: '03:00' },
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Fill in the variables/);
  });

  it('forgets a template’s values when it’s deleted', async () => {
    await request(app).delete(`/api/command-templates/${id.t}`).expect(200);
    expect(await db.query(`SELECT 1 FROM command_template_values`)).toHaveLength(0);
  });
});
