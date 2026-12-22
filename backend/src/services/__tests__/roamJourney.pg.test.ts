/**
 * A client's journey against a real Postgres: which access point and band an
 * interface is, a CAPsMAN controller's radios told as their CAPs, and whether
 * the client is on now. Runs when PG_E2E_URL names a test database.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { parseRoamLine } from '../../utils/roaming';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);
const readings: { device_id: string; _time: string; _value: number }[] = [];
jest.mock('../../config/influxdb', () => ({
  bucket: 'test',
  getQueryApi: () => ({ collectRows: async (_q: string, row: (r: unknown, m: unknown) => void) => { for (const r of readings) row(r, { get: (x: Record<string, unknown>, k: string) => x[k] }); } }),
}));

suite('a client’s journey against Postgres', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let clientJourney: typeof import('../roamJourney').clientJourney;
  let clientSignal: typeof import('../roamJourney').clientSignal;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-roam-'));
  const id: Record<string, number> = {};
  const MAC = '02:00:00:00:00:01';
  const to = new Date();
  const from = new Date(to.getTime() - 3_600_000);
  const line = (device: string, min: number, text: string) => parseRoamLine(`${MAC}@${text}`, new Date(from.getTime() + min * 60_000).toISOString(), device, id[device])!;

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query('DROP DATABASE IF EXISTS mtm_e2e_roam WITH (FORCE)');
    await admin.query('CREATE DATABASE mtm_e2e_roam');
    await admin.end();
    base.pathname = '/mtm_e2e_roam';
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-roaming-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    ({ clientJourney, clientSignal } = require('../roamJourney'));
    for (const n of ['Lobby', 'Hall', 'Controller', 'Cap-A']) {
      id[n] = (await db.query<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type) VALUES ($1, $2, 'u', 'x', 'wireless_ap') RETURNING id`,
        [n, `192.0.2.${Object.keys(id).length + 1}`]))[0]!.id;
    }
    await db.query(`INSERT INTO wireless_interfaces (device_id, name, frequency, band, config_json) VALUES
      ($1, 'wifi1', 5180, '5ghz-ax', '{}'), ($1, 'wifi2', NULL, '2ghz-ax', '{}'), ($2, 'cap-a-guest', NULL, NULL, '{"master-interface":"cap-a-5g"}')`, [id.Lobby, id.Controller]);
    await db.query(`INSERT INTO capsman_radios (controller_device_id, radio_mac, interface_name, local, matched_device_id, remote_cap_name, current_channel) VALUES
      ($1, '02:00:00:00:0A:01', 'cap-a-5g', FALSE, $2, 'Cap-A', '5745/ax/Ceee'), ($1, '02:00:00:00:0B:01', 'cap-b-2g', FALSE, NULL, 'Cap-B', '2412/ax')`, [id.Controller, id['Cap-A']]);
  });
  afterAll(async () => { await db?.pool.end(); fs.rmSync(dir, { recursive: true, force: true }); });
  beforeEach(async () => { readings.length = 0; await db.query('DELETE FROM clients'); });
  const onNow = (device: string, active: boolean, seenMinAgo = 0) => db.query(
    `INSERT INTO clients (device_id, mac_address, client_type, active, last_seen) VALUES ($1, $2, 'wireless', $3, NOW() - make_interval(mins => $4))`,
    [id[device], MAC.toLowerCase(), active, seenMinAgo]);

  it('gives a radio its band when the log line has no channel, and uses the polled signal', async () => {
    await onNow('Hall', true);
    readings.push({ device_id: String(id.Hall), _time: new Date(from.getTime() + 31 * 60_000).toISOString(), _value: -61 });
    const { journey, online } = await clientJourney(MAC, [
      line('Lobby', 5, 'wifi2(Home) connected, signal strength -60'), line('Lobby', 10, `wifi2(Home) roamed to ${MAC}@wifi1(Home), signal strength -66`),
      line('Hall', 30, 'wifi1(Home) connected, signal strength -90'),
    ], from, to, null);
    expect(online).toBe(true);
    expect(journey.stays.map((s) => [s.ap, s.band])).toEqual([['Lobby', '2.4'], ['Lobby', '5'], ['Hall', null]]);
    expect(journey.items[2]).toMatchObject({ kind: 'ap', signalAfter: -61, outcome: 'smooth' });
  });

  it('tells a controller’s radios as their CAPs, a guest SSID included', async () => {
    await onNow('Controller', true);
    const { journey } = await clientJourney(MAC, [
      line('Controller', 5, 'cap-a-5g(Home) connected, signal strength -60'),
      line('Controller', 10, `cap-a-5g(Home) roamed to ${MAC}@cap-b-2g(Home), signal strength -66`),
      line('Controller', 20, `cap-b-2g(Home) roamed to ${MAC}@cap-a-guest(Guest), signal strength -66`),
    ], from, to, null);
    expect(journey.stays.map((s) => [s.ap, s.deviceId, s.band])).toEqual([['Cap-A', id['Cap-A'], '5'], ['Cap-B', null, '2.4'], ['Cap-A', id['Cap-A'], '5']]);
    expect(journey.summary.apMoves).toBe(2);
  });

  it('charts the signal on the access point the client was on, from the log', async () => {
    await onNow('Hall', true);
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    for (const [device, min, text] of [['Lobby', 60, 'connected'], ['Hall', 30, 'connected']] as const) {
      await db.query(`INSERT INTO events (device_id, event_time, severity, topic, message, log_id) VALUES ($1, $2, 'info', 'wireless,info', $3, $4)`,
        [id[device], ago(min), `${MAC}@wifi1(Home) ${text}, signal strength -60`, `t${min}`]);
    }
    const read = (device: string, min: number, dbm: number) => readings.push({ device_id: String(id[device]), _time: ago(min), _value: dbm });
    for (let m = 58; m > 32; m--) read('Lobby', m, -40);
    for (let m = 28; m > 2; m--) { read('Hall', m, -55); if (m > 24) read('Lobby', m, -68); }
    const all = await clientSignal(MAC, 2, 5, null);
    expect([...new Set(all.points.map((p) => p.signal_strength))]).toEqual([-40, -55]);
    expect(all.leftOut).toEqual([]);
    // Another site's account sees nothing of it.
    expect((await clientSignal(MAC, 2, 5, 9_999)).points).toEqual([]);
  });

  it('ends at when the client was last seen when no access point has it', async () => {
    await onNow('Lobby', false, 20);
    const { journey, online } = await clientJourney(MAC, [line('Lobby', 5, 'wifi1(Home) connected, signal strength -60')], from, to, null);
    expect(online).toBe(false);
    expect(Math.round((to.getTime() - Date.parse(journey.stays[0]!.to!)) / 60_000)).toBe(20);
  });
});
