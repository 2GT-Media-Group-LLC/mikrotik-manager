/**
 * The client path past the top of the site: the SNMP gateway, then the
 * internet over its WAN, against a real Postgres.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import type { PathHop } from '../clientPath';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('the SNMP gateway and the internet on the client path', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../../config/database');
  let withGateway: typeof import('../clientPath').withGateway;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-sitegateway-'));
  const id: Record<string, number> = {};

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_sitegateway';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-sitegateway-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../../utils/secrets').initSecrets();
    db = require('../../../config/database');
    await require('../../../db/migrate').runMigrations();
    withGateway = require('../clientPath').withGateway;

    for (const s of ['hq', 'branch']) {
      id[s] = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [s]))[0].id;
    }
    const device = async (key: string, site: string) => {
      id[key] = (await db.query<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
         VALUES ($1, $2, 'u', 'x', $3) RETURNING id`, [key, `10.0.0.${Object.keys(id).length + 10}`, id[site]]))[0].id;
    };
    await device('core', 'hq');
    await device('access', 'hq');
    await device('byname', 'hq');
    await device('branchcore', 'branch');

    // The EFG, as discovery hears it from the core and as SNMP reads it.
    await db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_interface, neighbor_address, neighbor_identity, link_type)
       VALUES ($1, 'sfp28-1', 'eth4', '192.168.0.1', 'gw-efg', 'lldp'),
              ($2, 'ether1', 'eth5', '10.9.9.9', 'GW-EFG', 'lldp'),
              ($3, 'ether1', 'eth1', '192.168.0.1', 'gw-efg', 'lldp')`,
      [id.core, id.byname, id.branchcore]);
    const src = (await db.query<{ id: number }>(
      `INSERT INTO client_ip_sources (site_id, name, address, version) VALUES ($1, 'UniFi EFG', '192.168.0.1', 'v2c') RETURNING id`,
      [id.hq]))[0].id;
    await db.query(`INSERT INTO gateway_status (source_id, status) VALUES ($1, $2::jsonb)`, [src, JSON.stringify({
      system: { name: 'gw-efg' }, identity: {},
      interfaces: [{ name: 'br0', up: true, speedMbps: 10000 }, { name: 'eth2', up: true, speedMbps: 10000 }],
    })]);
    await db.query(
      `INSERT INTO gateway_networks (source_id, cidr, gateway, iface) VALUES
         ($1, '192.168.0.0/24', '192.168.0.1', 'br0'),
         ($1, '172.24.10.0/24', '172.24.10.1', 'br10'),
         ($1, '203.0.113.0/24', '203.0.113.7', 'eth2')`, [src]);
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds the gateway the top device is cabled to, then the internet over its WAN', async () => {
    const out = await withGateway(id.core, []);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ kind: 'gateway', name: 'UniFi EFG', ip: '192.168.0.1', from_port: 'sfp28-1', port: 'eth4', ok: true, managed: false });
    expect(out[1]).toMatchObject({
      kind: 'internet', name: 'Internet', from_port: 'eth2',
      wan: [{ iface: 'eth2', address: '203.0.113.7', up: true, speedMbps: 10000 }],
    });
  });

  it('names the ISP that owns the WAN address, from the IP-to-ASN database', async () => {
    const asn = require('../../../utils/asnDatabase');
    asn.setAsnTableForTest(asn.parseAsnTsv('203.0.113.0\t203.0.113.255\t64500\tUS\tEXFIBER - Example Fiber\n'));
    try {
      const out = await withGateway(id.core, []);
      expect(out[1].wan?.[0].isp).toEqual({ asn: 64500, org: 'Example Fiber', country: 'US' });
    } finally {
      asn.setAsnTableForTest(null);
    }
  });

  it('knows the gateway by its SNMP name when discovery heard another address', async () => {
    const out = await withGateway(id.byname, []);
    expect(out.map((h) => h.kind)).toEqual(['gateway', 'internet']);
  });

  it('turns an unmanaged last step that is the gateway into the gateway', async () => {
    const top: PathHop = { device_id: null, name: 'gw-efg', device_type: null, ip: '172.24.10.1', managed: false, from_port: 'ether8', port: 'eth3', how: 'discovery' };
    const up: PathHop = { device_id: id.core, name: 'core', device_type: null, ip: null, managed: true, from_port: 'ether1', port: 'ether2', how: 'stp' };
    const out = await withGateway(id.access, [up, top]);
    expect(out.map((h) => h.kind ?? h.name)).toEqual(['core', 'gateway', 'internet']);
    expect(out[1]).toMatchObject({ from_port: 'ether8', port: 'eth3', name: 'UniFi EFG' });
  });

  it('leaves the path alone without a link to the gateway, or in a site without one', async () => {
    const up: PathHop = { device_id: id.access, name: 'access', device_type: null, ip: null, managed: true, from_port: 'ether1', port: 'ether2', how: 'stp' };
    expect(await withGateway(id.byname, [up])).toEqual([up]);
    // The branch core hears the same box, but the branch has no SNMP gateway.
    expect(await withGateway(id.branchcore, [])).toEqual([]);
  });

  it('takes only a gateway as the way out, not an access point read over SNMP (#607)', async () => {
    const ap = (await db.query<{ id: number }>(
      `INSERT INTO client_ip_sources (site_id, name, address, version, role) VALUES ($1, 'AP01', '192.168.0.50', 'v2c', 'ap') RETURNING id`,
      [id.hq]))[0].id;
    await db.query(`INSERT INTO gateway_networks (source_id, cidr, gateway, iface) VALUES ($1, '2.2.2.0/24', '2.2.2.2', 'br-lan0_zone0')`, [ap]);
    await db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_interface, neighbor_address, neighbor_identity, link_type)
       VALUES ($1, 'ether5', 'eth0', '192.168.0.50', 'Grandstream', 'lldp')`, [id.access]);
    try {
      // The access switch is cabled to the AP, not to the gateway: no gateway and no internet past it.
      expect(await withGateway(id.access, [])).toEqual([]);
    } finally {
      await db.query(`DELETE FROM topology_links WHERE from_device_id = $1 AND neighbor_address = '192.168.0.50'`, [id.access]);
      await db.query(`DELETE FROM client_ip_sources WHERE id = $1`, [ap]);
    }
  });

  it('leaves a path that went into a site the viewer can’t see', async () => {
    const away: PathHop = { device_id: null, name: 'elsewhere', device_type: null, ip: '192.168.0.1', managed: true, other_site: true, from_port: null, port: null, how: 'discovery' };
    expect(await withGateway(id.access, [away])).toEqual([away]);
  });
});
