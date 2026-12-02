/**
 * The New client alert (#549) against a real database: a client new to its
 * site is reported once, by a device the rule covers, and not for a device's
 * first poll, a client the site already had, or a device the rule leaves out.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('New client alert', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let collector: typeof import('../../services/mikrotik/DeviceCollector');
  let alerts: typeof import('../../services/AlertService');
  let dispatch: jest.SpyInstance;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-newclients-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_newclients';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-newclients-key-0123456789abcdef0123456789';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../migrate').runMigrations();
    collector = require('../../services/mikrotik/DeviceCollector');
    alerts = require('../../services/AlertService');
    dispatch = jest.spyOn(alerts.alertService, 'dispatch').mockResolvedValue();
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  type Row = Parameters<typeof collector.upsertClients>[2][number];
  const row = (mac: string, hostname: string | null = null, ip: string | null = null, iface = 'ether2'): Row =>
    [mac, hostname, ip, iface, null, 0, 0, null, 'wired', null, null];
  const seen = async (deviceId: number, rows: Row[]) => {
    dispatch.mockClear();
    await collector.upsertClients(deviceId, `dev-${deviceId}`, rows);
    return dispatch.mock.calls.map((c) => c[1] as string);
  };

  it('reports a client new to the site once, from a chosen device, named from the other sightings', async () => {
    const [site] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('nc-site') RETURNING id`);
    const dev = async (name: string) => (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
       VALUES ($1, '192.0.2.1', 'admin', 'x', $2) RETURNING id`, [name, site.id]))[0].id;
    const router = await dev('nc-router');
    const ap = await dev('nc-ap');
    const other = await dev('nc-switch');
    await alerts.alertService.upsertRule('client_new', { enabled: true, cooldown_min: 60, device_ids: [router] });

    // First polls: everything is recorded, nothing reported.
    expect(await seen(router, [row('02:00:00:00:00:01')])).toEqual([]);
    expect(await seen(ap, [row('02:00:00:00:00:01')])).toEqual([]);
    expect(await seen(other, [row('02:00:00:00:00:09')])).toEqual([]);

    // A phone joins the access point, which the rule leaves out...
    expect(await seen(ap, [row('02:00:00:00:00:01'), row('02:00:00:00:00:02', 'phone', null, 'wifi1')])).toEqual([]);
    // ...and the router sees it a poll later: reported, with the AP's hostname.
    expect(await seen(router, [row('02:00:00:00:00:01'), row('02:00:00:00:00:02', null, '192.0.2.50', 'bridge1')]))
      .toEqual(['New client on dev-' + router + ': phone (02:00:00:00:00:02), 192.0.2.50 on bridge1']);
    expect(dispatch.mock.calls[0][2]).toMatchObject({ deviceId: router });

    // Not again: the rule covering every device now, a third device sees it.
    await alerts.alertService.upsertRule('client_new', { enabled: true, cooldown_min: 60, device_ids: [] });
    expect(await seen(other, [row('02:00:00:00:00:09'), row('02:00:00:00:00:02')])).toEqual([]);

    // A client the site had before (first sighting over an hour ago) isn't new.
    await db.query(`INSERT INTO client_macs_seen (site_id, mac, first_seen) VALUES ($1, '02:00:00:00:00:03', NOW() - INTERVAL '2 hours')`, [site.id]);
    expect(await seen(router, [row('02:00:00:00:00:01'), row('02:00:00:00:00:03')])).toEqual([]);

    // With the rule off, a new client is recorded but not reported, and isn't
    // reported later either once it's over an hour old.
    await alerts.alertService.upsertRule('client_new', { enabled: false, cooldown_min: 60 });
    expect(await seen(router, [row('02:00:00:00:00:01'), row('02:00:00:00:00:04')])).toEqual([]);
    const [rec] = await db.query<{ settled_at: string | null }>(
      `SELECT settled_at FROM client_macs_seen WHERE site_id = $1 AND mac = '02:00:00:00:00:04'`, [site.id]);
    expect(rec).toEqual({ settled_at: null });

    // Leaving device_ids out keeps the list; the rule's own list is [] here.
    const [r] = await db.query<{ device_ids: number[] | null }>(`SELECT device_ids FROM alert_rules WHERE event_type = 'client_new'`);
    expect(r.device_ids).toBeNull();
  });

  it('leaves out network gear and puts many new clients in one alert', async () => {
    const [site] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('nc-site-2') RETURNING id`);
    const [d] = await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
       VALUES ('nc-core', '192.0.2.2', 'admin', 'x', $1) RETURNING id`, [site.id]);
    await alerts.alertService.upsertRule('client_new', { enabled: true, cooldown_min: 60, device_ids: [] });
    await seen(d.id, [row('02:00:00:00:01:00')]);

    // VRRP's virtual MAC is the router, not a client.
    expect(await seen(d.id, [row('02:00:00:00:01:00'), row('00:00:5e:00:01:0a')])).toEqual([]);

    const many = Array.from({ length: 12 }, (_, i) => row(`02:00:00:00:02:${String(i).padStart(2, '0')}`));
    const sent = await seen(d.id, [row('02:00:00:00:01:00'), ...many]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^12 new clients on dev-\d+: 02:00:00:00:02:00 on ether2; .*02:00:00:00:02:09 on ether2; and 2 more$/);
  });
});
