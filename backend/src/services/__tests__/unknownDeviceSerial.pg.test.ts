import { randomBytes } from 'crypto';
import { Client } from 'pg';
import type { DeviceRow } from '../mikrotik/DeviceCollector';

const pgUrl = process.env.PG_E2E_URL;
const suite = pgUrl ? describe : describe.skip;
// As the other Postgres suites: dropping the test database at the end ran
// past Jest's default 5 s on a slower machine (WSL2, #566).
jest.setTimeout(120_000);

suite('force-added serial reconciliation (PostgreSQL)', () => {
  const database = `mtm_e2e_force_serial_${randomBytes(6).toString('hex')}`;
  let db: typeof import('../../config/database');
  let resolve: typeof import('../unknownDeviceSerial').resolveUnknownDeviceSerial;
  let admin: Client;
  let siteId: number;
  let otherSiteId: number;

  beforeAll(async () => {
    const url = new URL(pgUrl!);
    if (!/test|e2e/i.test(url.pathname)) throw new Error('PG_E2E_URL must name a test database');
    admin = new Client({ connectionString: pgUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}"`);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    jest.resetModules();
    db = await import('../../config/database');
    await (await import('../../db/migrate')).runMigrations();
    resolve = (await import('../unknownDeviceSerial')).resolveUnknownDeviceSerial;
    siteId = (await db.query<{ id: number }>('SELECT id FROM sites WHERE is_default'))[0].id;
    otherSiteId = (await db.query<{ id: number }>("INSERT INTO sites (name) VALUES ('Other site') RETURNING id"))[0].id;
  }, 120_000);

  afterAll(async () => {
    await db?.pool.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await db.query('DELETE FROM remote_sites');
    await db.query('DELETE FROM devices');
    await db.query('DELETE FROM tags');
  });

  async function addDevice(opts: {
    name: string; serial?: string; status?: string; site?: number; candidate?: boolean; port?: number;
  }): Promise<DeviceRow> {
    return (await db.query<DeviceRow>(
      `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted,
                            ssh_port, ssh_username, ssh_password_encrypted, status, site_id,
                            serial_number, jump_host_id, force_add_pending)
       VALUES ($1, $2, $3, 'admin', $4, 22, 'admin', $5, $6, $7, $8, NULL, $9) RETURNING *`,
      [opts.name, opts.candidate ? '192.0.2.2' : '192.0.2.1', opts.port ?? 8729,
        `${opts.name}-api`, `${opts.name}-ssh`, opts.status ?? 'unknown', opts.site ?? siteId,
        opts.serial ?? null, opts.candidate ?? false],
    ))[0];
  }

  it('clears the pending flag when a successful SSH refresh marks the device online', async () => {
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    const { refreshOverSsh } = await import('../sshOnly');
    await refreshOverSsh(candidate, {
      identity: null, rosVersion: null, model: null, serial: null, firmware: null, architecture: null,
    });
    expect(await db.query('SELECT status, force_add_pending FROM devices WHERE id = $1', [candidate.id]))
      .toEqual([{ status: 'online', force_add_pending: false }]);
  });

  it('clears the pending flag only when API collection marks the device online', async () => {
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    const { DeviceCollector } = await import('../mikrotik/DeviceCollector');
    const collector: InstanceType<typeof DeviceCollector> = Object.create(DeviceCollector.prototype);
    Object.defineProperty(collector, 'device', { value: candidate });
    await collector.updateDeviceStatus('offline');
    expect(await db.query('SELECT status, force_add_pending FROM devices WHERE id = $1', [candidate.id]))
      .toEqual([{ status: 'offline', force_add_pending: true }]);
    await collector.updateDeviceStatus('online');
    expect(await db.query('SELECT status, force_add_pending FROM devices WHERE id = $1', [candidate.id]))
      .toEqual([{ status: 'online', force_add_pending: false }]);
  });

  it('removes a new duplicate of an online device, retaining its record and event', async () => {
    const existing = await addDevice({ name: 'existing', serial: 'Ab12', status: 'online' });
    const candidate = await addDevice({ name: 'candidate', candidate: true });

    await expect(resolve(candidate, 'ab12')).resolves.toEqual({ action: 'removed', deviceId: existing.id, disabled: false });
    expect(await db.query('SELECT id FROM devices WHERE id = $1', [candidate.id])).toHaveLength(0);
    expect(await db.query('SELECT id FROM devices WHERE id = $1', [existing.id])).toHaveLength(1);
    expect(await db.query('SELECT id FROM events WHERE device_id = $1', [existing.id])).toHaveLength(1);
  });

  it('keeps a failed first poll unknown, records its error, and detects a duplicate on retry', async () => {
    const existing = await addDevice({ name: 'existing', serial: 'AB12', status: 'online' });
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    const { PollerService } = await import('../PollerService');
    const poller = Object.assign(Object.create(PollerService.prototype) as {
      recordPollOutcome(id: number, kind: string, duration: number, error: string): Promise<void>;
      recordDeviceFailure(id: number, message: string): Promise<void>;
    }, {
      getDevice: async (id: number) => (await db.query<DeviceRow>('SELECT * FROM devices WHERE id = $1', [id]))[0],
      phases: new Map(),
    });

    await poller.recordPollOutcome(candidate.id, 'full', 100, 'connection failed');
    await poller.recordDeviceFailure(candidate.id, 'connection failed');
    const [row] = await db.query<{ status: string; force_add_pending: boolean }>(
      'SELECT status, force_add_pending FROM devices WHERE id = $1', [candidate.id],
    );
    expect(row).toEqual({ status: 'unknown', force_add_pending: true });
    const [stats] = await db.query<{ last_error: string }>(
      'SELECT last_error FROM device_poll_stats WHERE device_id = $1 AND kind = $2', [candidate.id, 'full'],
    );
    expect(stats.last_error).toBe('connection failed');
    await expect(resolve(candidate, 'AB12')).resolves.toEqual({ action: 'removed', deviceId: existing.id, disabled: false });
  });

  it('keeps an online device and its clients online after one missed poll', async () => {
    const device = await addDevice({ name: 'online', status: 'online' });
    await db.query(
      "INSERT INTO clients (device_id, mac_address, active) VALUES ($1, '02:00:00:00:00:01', TRUE)", [device.id],
    );
    await db.query("UPDATE app_settings SET value = '2'::jsonb WHERE key = 'offline_after_failed_polls'");
    const { PollerService } = await import('../PollerService');
    const poller = Object.assign(Object.create(PollerService.prototype) as {
      recordDeviceFailure(id: number, message: string): Promise<void>;
    }, {
      getDevice: async (id: number) => (await db.query<DeviceRow>('SELECT * FROM devices WHERE id = $1', [id]))[0],
    });

    await poller.recordDeviceFailure(device.id, 'connection failed');

    expect(await db.query('SELECT status, poll_failures FROM devices WHERE id = $1', [device.id]))
      .toEqual([{ status: 'online', poll_failures: 1 }]);
    expect(await db.query('SELECT active FROM clients WHERE device_id = $1', [device.id]))
      .toEqual([{ active: true }]);
    expect(await db.query('SELECT id FROM device_availability WHERE device_id = $1', [device.id])).toHaveLength(0);
  });

  it('merges connection settings and tags into an offline record without losing history', async () => {
    const existing = await addDevice({ name: 'existing', serial: 'AB12', status: 'offline' });
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    const tag = (await db.query<{ id: number }>("INSERT INTO tags (name) VALUES ('candidate-tag') RETURNING id"))[0].id;
    await db.query('INSERT INTO device_tags (device_id, tag_id) VALUES ($1, $2)', [candidate.id, tag]);
    await db.query("INSERT INTO events (device_id, severity, topic, message) VALUES ($1, 'info', 'test', 'history')", [existing.id]);

    await expect(resolve(candidate, 'AB12')).resolves.toEqual({ action: 'merged', deviceId: existing.id, disabled: false });
    const [updated] = await db.query<{ ip_address: string; api_password_encrypted: string; ssh_password_encrypted: string; serial_number: string }>(
      'SELECT ip_address, api_password_encrypted, ssh_password_encrypted, serial_number FROM devices WHERE id = $1', [existing.id],
    );
    expect(updated).toMatchObject({
      ip_address: '192.0.2.2', api_password_encrypted: 'candidate-api',
      ssh_password_encrypted: 'candidate-ssh', serial_number: 'AB12',
    });
    expect(await db.query('SELECT id FROM devices WHERE id = $1', [candidate.id])).toHaveLength(0);
    expect(await db.query('SELECT tag_id FROM device_tags WHERE device_id = $1 AND tag_id = $2', [existing.id, tag])).toHaveLength(1);
    expect(await db.query("SELECT id FROM events WHERE device_id = $1 AND message = 'history'", [existing.id])).toHaveLength(1);
  });

  it.each([['offline', 'merged'], ['online', 'removed']])(
    'keeps remote sites tracked when a duplicate of an %s device is %s (#567)', async (status, action) => {
      const existing = await addDevice({ name: 'existing', serial: 'AB12', status });
      const candidate = await addDevice({ name: 'candidate', candidate: true });
      const other = await addDevice({ name: 'other-hub' });
      const site = async (name: string, hub: number, device: number | null) => (await db.query<{ id: number }>(
        `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key, device_id)
         VALUES ($1, $2, 'wg-sites', $3, '10.255.0.1/24', $4, $5) RETURNING id`,
        [name, hub, `10.255.0.${hub % 200 + 2}/24`, `${name.padEnd(43, 'A')}=`, device]))[0].id;
      // The duplicate is a hub for one site and the router of another.
      const asHub = await site('as-hub', candidate.id, null);
      const asRouter = await site('as-router', other.id, candidate.id);

      await expect(resolve(candidate, 'AB12')).resolves.toMatchObject({ action, deviceId: existing.id });
      expect(await db.query('SELECT id, hub_device_id, device_id FROM remote_sites ORDER BY id')).toEqual([
        { id: asHub, hub_device_id: existing.id, device_id: null },
        { id: asRouter, hub_device_id: other.id, device_id: existing.id },
      ]);
    });

  it.each([['offline', 'merged'], ['online', 'removed']])(
    'flags, rather than fails every poll, a duplicate of an %s device whose remote sites share an address with its own (#567)', async (status) => {
      const existing = await addDevice({ name: 'existing', serial: 'AB12', status });
      const candidate = await addDevice({ name: 'candidate', candidate: true });
      // Both records are the same hub, each with a site on 10.255.0.5: their sites can't move to one record.
      for (const [n, hub] of [['one', existing.id], ['two', candidate.id]] as const) {
        await db.query(
          `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key)
           VALUES ($1, $2, 'wg-sites', '10.255.0.5/24', '10.255.0.1/24', $3)`, [n, hub, `${n.padEnd(43, 'A')}=`]);
      }
      await expect(resolve(candidate, 'AB12')).resolves.toEqual({ action: 'flagged' });
      expect(await db.query('SELECT name, hub_device_id FROM remote_sites ORDER BY name')).toEqual([
        { name: 'one', hub_device_id: existing.id }, { name: 'two', hub_device_id: candidate.id },
      ]);
      const [row] = await db.query<{ status: string }>('SELECT status FROM devices WHERE id = $1', [candidate.id]);
      expect(row.status).toBe('disabled');
      expect(await db.query("SELECT message FROM events WHERE device_id = $1 AND severity = 'info'", [existing.id])).toEqual([]);
    });

  it('flags a cross-site match without changing or identifying the other record', async () => {
    const existing = await addDevice({ name: 'existing', serial: 'AB12', status: 'offline', site: otherSiteId });
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    await expect(resolve(candidate, 'AB12')).resolves.toEqual({ action: 'flagged' });
    const [row] = await db.query<{ status: string }>('SELECT status FROM devices WHERE id = $1', [candidate.id]);
    expect(row.status).toBe('disabled');
    expect(await db.query("SELECT id FROM devices WHERE id = $1 AND name = 'existing'", [existing.id])).toHaveLength(1);
  });

  it('finds and preserves a previously pinned serial even if the serial column was never populated', async () => {
    const existing = await addDevice({ name: 'existing', status: 'offline' });
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    await db.query(
      "INSERT INTO device_identity_pins (device_id, kind, fingerprint) VALUES ($1, 'serial', 'AB12')",
      [existing.id],
    );
    await expect(resolve(candidate, 'AB12')).resolves.toEqual({ action: 'merged', deviceId: existing.id, disabled: false });
    const [row] = await db.query<{ serial_number: string }>('SELECT serial_number FROM devices WHERE id = $1', [existing.id]);
    expect(row.serial_number).toBe('AB12');
  });

  it('flags a conflicting pinned TLS identity instead of merging', async () => {
    const existing = await addDevice({ name: 'existing', serial: 'AB12', status: 'offline' });
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    await db.query(
      "INSERT INTO device_identity_pins (device_id, kind, fingerprint) VALUES ($1, 'api-tls', 'aaaa'), ($2, 'api-tls', 'bbbb')",
      [existing.id, candidate.id],
    );
    await expect(resolve(candidate, 'AB12')).resolves.toEqual({ action: 'flagged' });
    const rows = await db.query<{ id: number; status: string }>(
      'SELECT id, status FROM devices WHERE id = ANY($1::int[]) ORDER BY id', [[existing.id, candidate.id]],
    );
    expect(rows).toEqual([{ id: existing.id, status: 'offline' }, { id: candidate.id, status: 'disabled' }]);
  });

  it('rolls back the merge if the duplicate cannot be removed', async () => {
    const existing = await addDevice({ name: 'existing', serial: 'AB12', status: 'offline' });
    const candidate = await addDevice({ name: 'candidate', candidate: true });
    await db.query(`CREATE FUNCTION fail_force_serial_delete() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'test delete failure'; END; $$ LANGUAGE plpgsql`);
    await db.query('CREATE TRIGGER fail_force_serial_delete BEFORE DELETE ON devices FOR EACH ROW EXECUTE FUNCTION fail_force_serial_delete()');
    try {
      await expect(resolve(candidate, 'AB12')).rejects.toThrow('test delete failure');
      const rows = await db.query<{ name: string; ip_address: string }>(
        'SELECT name, ip_address FROM devices WHERE id = ANY($1::int[]) ORDER BY id', [[existing.id, candidate.id]],
      );
      expect(rows).toEqual([
        { name: 'existing', ip_address: '192.0.2.1' },
        { name: 'candidate', ip_address: '192.0.2.2' },
      ]);
      expect(await db.query('SELECT id FROM events WHERE device_id = $1', [existing.id])).toHaveLength(0);
    } finally {
      await db.query('DROP TRIGGER fail_force_serial_delete ON devices');
      await db.query('DROP FUNCTION fail_force_serial_delete()');
    }
  });

  it('serializes simultaneous force-adds with the same serial', async () => {
    const first = await addDevice({ name: 'first', candidate: true });
    const second = await addDevice({ name: 'second', candidate: true });
    const results = await Promise.all([resolve(first, 'AB12'), resolve(second, 'AB12')]);
    expect(results.map((r) => r.action).sort()).toEqual(['continue', 'merged']);
    const rows = await db.query<{ serial_number: string }>('SELECT serial_number FROM devices');
    expect(rows).toEqual([{ serial_number: 'AB12' }]);
  });
});
