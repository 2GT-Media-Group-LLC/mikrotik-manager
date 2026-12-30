/**
 * Where a client is shown, and a device's way up, against a real Postgres (#363).
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 *
 * The fabric is the reporter's: access switches with an LACP bond (Po1) to a
 * core switch, a router above that, and an out-of-band management router on
 * a dedicated port of every device. RouterOS names a bonded bridge port by
 * its path ("bridge/Po1/sfp-sfpplus1") in the neighbour table.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { INFRA_PORTS_CTE, CLIENT_PORT_RANK, CLIENT_SIGHTING_ORDER, CLIENT_PAGE_ORDER, CLIENT_MAC_COLUMNS, CLIENT_NAMES_CTE, CLIENT_NAMES_COLUMNS, CLIENT_NAMES_JOIN, UPSTREAM_LINK_ORDER } from '../clientPorts';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('client port and upstream choice against Postgres (#363)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-clientports-'));
  const id: Record<string, number> = {};

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_clientports';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-clientports-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    const devices: Array<[string, string, string, string]> = [
      // key, name, management address, interface holding it
      ['rtr', '01-RTR01', '10.99.0.10', 'ether1'],
      ['csw', '01-CSW01', '10.99.0.11', 'ether1'],
      ['asw', '01-ASW01-2F', '10.99.0.13', 'ether49'],
      ['mgmt', '99-MGMT-RTR01', '10.99.0.1', 'vlan99'],
      ['inband', '01-ASW02-INBAND', '10.0.10.15', 'bridge'],
      ['vlanmgmt', '01-ASW03-VLANMGMT', '10.99.0.16', 'vlan99-mgmt'],
    ];
    for (const [key, n, ip, iface] of devices) {
      id[key] = (await db.query<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, ip_addresses_jsonb)
         VALUES ($1, $2, 'u', 'x', $3::jsonb) RETURNING id`,
        [n, ip, JSON.stringify([{ address: `${ip}/24`, interface: iface, dynamic: false }])],
      ))[0].id;
    }
    const link = (from: string, fromIf: string, to: string | null, toIf: string, addr: string, ident: string) =>
      db.query(
        `INSERT INTO topology_links (from_device_id, from_interface, to_device_id, to_interface, neighbor_address, neighbor_identity)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id[from], fromIf, to ? id[to] : null, toIf, addr, ident],
      );
    // The management link is the oldest row, as on the reporter's site.
    await link('asw', 'ether49', 'mgmt', 'vlan99', '10.99.0.1', '99-MGMT-RTR01');
    await link('asw', 'bridge/Po1/sfp-sfpplus1', 'csw', 'bridge/Po6/sfp-sfpplus6', '10.99.0.11', '01-CSW01');
    await link('csw', 'sfp-sfpplus6', 'asw', 'bridge/Po1/sfp-sfpplus1', '10.99.0.13', '01-ASW01-2F');
    await link('csw', 'bridge/Po1/sfp-sfpplus1', 'rtr', 'bridge/Po3/sfp-sfpplus3', '10.99.0.10', '01-RTR01');
    await link('rtr', 'sfp-sfpplus3', 'csw', 'bridge/Po1/sfp-sfpplus1', '10.99.0.11', '01-CSW01');
    // An unmanaged AP: not infrastructure, clients behind it stay on ether7.
    await link('asw', 'ether7', null, 'eth0', '10.0.10.50', 'some-unmanaged-ap');
    // Several managed neighbours on one port (an unmanaged switch in between):
    // the topology leaves to_device_id empty, but it's still an uplink.
    await link('rtr', 'ether2', null, 'bridge/ether9', '10.99.0.11', '01-CSW01');
    await link('inband', 'ether1', 'mgmt', 'vlan99', '10.99.0.1', '99-MGMT-RTR01');
    await link('inband', 'sfp-sfpplus1', 'csw', 'bridge/Po8/sfp-sfpplus8', '10.99.0.11', '01-CSW01');
    await link('vlanmgmt', 'ether49', 'mgmt', 'vlan99', '10.99.0.1', '99-MGMT-RTR01');
    await link('vlanmgmt', 'sfp-sfpplus1', 'csw', 'bridge/Po9/sfp-sfpplus9', '10.99.0.11', '01-CSW01');

    const ports: Array<[string, string]> = [
      ['asw', 'Po1'], ['asw', 'ether5'], ['asw', 'ether7'],
      ['csw', 'Po6'], ['csw', 'Po1'], ['rtr', 'Po3'], ['rtr', 'ether2'],
      ['inband', 'sfp-sfpplus1'], ['vlanmgmt', 'sfp-sfpplus1'],
    ];
    for (const [d, p] of ports) {
      await db.query(`INSERT INTO bridge_vlan_entries (device_id, bridge, port) VALUES ($1, 'bridge', $2)`, [id[d], p]);
    }

    const seen = (d: string, mac: string, iface: string, ageSec: number, active = true, type = 'wired') =>
      db.query(
        `INSERT INTO clients (device_id, mac_address, interface_name, active, client_type, last_seen)
         VALUES ($1, $2, $3, $4, $5, NOW() - make_interval(secs => $6))`,
        [id[d], mac, iface, active, type, ageSec],
      );
    // A PC on an access port, also learned by the core on its bond and by the router (ARP).
    await seen('asw', '02:00:00:00:00:01', 'ether5', 60);
    await seen('csw', '02:00:00:00:00:01', 'Po6', 10);
    await seen('rtr', '02:00:00:00:00:01', 'vlan10', 5);
    // Behind an unmanaged AP on ether7.
    await seen('asw', '02:00:00:00:00:02', 'ether7', 60);
    await seen('csw', '02:00:00:00:00:02', 'Po6', 1);
    // Known only to the router by ARP, and to the core on its uplink.
    await seen('rtr', '02:00:00:00:00:03', 'vlan10', 5);
    await seen('csw', '02:00:00:00:00:03', 'Po1', 1);
    // A live sighting beats a stale edge one.
    await seen('asw', '02:00:00:00:00:04', 'ether5', 86_400, false);
    await seen('csw', '02:00:00:00:00:04', 'Po6', 1);
    // Seen on the router's ether2, which faces an unmanaged switch with the core
    // behind it, and on an access port: ether2 is an uplink, so the access port wins.
    await seen('rtr', '02:00:00:00:00:05', 'ether2', 1);
    await seen('asw', '02:00:00:00:00:05', 'ether5', 30);
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function picks(): Promise<Record<string, string>> {
    const rows = await db.query<{ mac_address: string; device_id: number; interface_name: string }>(
      `WITH ${INFRA_PORTS_CTE}
       SELECT DISTINCT ON (c.mac_address) c.mac_address, c.device_id, c.interface_name
         FROM clients c
        ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}`,
    );
    const name = Object.fromEntries(Object.entries(id).map(([k, v]) => [v, k]));
    return Object.fromEntries(rows.map((r) => [r.mac_address, `${name[r.device_id]}/${r.interface_name}`]));
  }

  // Folded into the query, the list was worked out again for every sighting (#697).
  it('works out the managed ports and the names once per query', async () => {
    const plan = (await db.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN WITH ${INFRA_PORTS_CTE}, ${CLIENT_NAMES_CTE}
       SELECT DISTINCT ON (c.mac_address) c.mac_address, ${CLIENT_NAMES_COLUMNS}
         FROM clients c JOIN devices d ON d.id = c.device_id
         LEFT JOIN client_names cn ON ${CLIENT_NAMES_JOIN('c', 'd')}
        ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}`,
    )).map((r) => r['QUERY PLAN']).join('\n');
    expect(plan).toMatch(/CTE infra_ports/);
    expect(plan).toMatch(/CTE client_names/);
  });

  // Read again for each sighting, they took the Clients page past its time limit with 300 devices.
  it('reads the ports, links and bridges once, however many sightings there are', async () => {
    const plan = (await db.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) WITH ${INFRA_PORTS_CTE}
       SELECT DISTINCT ON (c.mac_address) c.mac_address FROM clients c
        ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}`,
    )).map((r) => r['QUERY PLAN']);
    const reads = plan.filter((l) => /(Scan.* on (infra_ports|topology_links ul|device_bridges))\b/.test(l));
    expect(reads.length).toBeGreaterThanOrEqual(4);
    expect(reads.filter((l) => !/loops=1\)|never executed/.test(l))).toEqual([]);
  });

  it('fills in the VLAN a client\'s sightings agree on, live ones first (#729)', async () => {
    const cases: Record<string, { sightings: [string, boolean, number | null][]; vlan: number | null }> = {
      '02:00:00:00:07:01': { sightings: [['asw', true, null], ['csw', true, 20], ['rtr', true, 20]], vlan: 20 },
      '02:00:00:00:07:02': { sightings: [['asw', true, 10], ['csw', true, 20]], vlan: null },
      '02:00:00:00:07:03': { sightings: [['asw', false, 10], ['csw', true, 20]], vlan: 20 },
      '02:00:00:00:07:04': { sightings: [['asw', false, 10], ['csw', true, null]], vlan: null },
      '02:00:00:00:07:05': { sightings: [['asw', false, 10], ['csw', false, 10]], vlan: 10 },
      '02:00:00:00:07:06': { sightings: [['asw', false, 10], ['csw', false, 20]], vlan: null },
    };
    try {
      for (const [mac, c] of Object.entries(cases)) {
        for (const [device, active, vlan] of c.sightings) {
          await db.query(`INSERT INTO clients (device_id, mac_address, interface_name, active, vlan_id) VALUES ($1, $2, 'ether9', $3, $4)`,
            [id[device], mac, active, vlan]);
        }
      }
      const rows = await db.query<{ mac: string; vlan_id: number | null }>(
        `WITH ${CLIENT_NAMES_CTE} SELECT mac, vlan_id FROM client_names WHERE mac LIKE '02:00:00:00:07:%'`);
      expect(Object.fromEntries(rows.map((r) => [r.mac, r.vlan_id])))
        .toEqual(Object.fromEntries(Object.entries(cases).map(([mac, c]) => [mac, c.vlan])));
    } finally {
      await db.query(`DELETE FROM clients WHERE mac_address LIKE '02:00:00:00:07:%'`);
    }
  });

  // COUNT(DISTINCT) sorts for each client, 1.5 seconds in all with 60,000 of them. The plan doesn't show it.
  it('works out the names and VLANs without a sort for each client', () => {
    expect(CLIENT_NAMES_CTE).not.toMatch(/DISTINCT/i);
  });

  it('shows a client on the edge port, not on an uplink bond', async () => {
    const p = await picks();
    expect(p['02:00:00:00:00:01']).toBe('asw/ether5');
    expect(p['02:00:00:00:00:02']).toBe('asw/ether7');
  });

  it('prefers an ARP sighting to an uplink, and a live sighting to a stale edge one', async () => {
    const p = await picks();
    expect(p['02:00:00:00:00:03']).toBe('rtr/vlan10');
    expect(p['02:00:00:00:00:04']).toBe('csw/Po6');
  });

  it('treats a port with managed neighbours as an uplink even where the topology left it unmatched', async () => {
    expect((await picks())['02:00:00:00:00:05']).toBe('asw/ether5');
  });

  it('ranks the bond on both ends as infrastructure', async () => {
    const rows = await db.query<{ device_id: number; interface_name: string; rank: number }>(
      `WITH ${INFRA_PORTS_CTE}
       SELECT c.device_id, c.interface_name, ${CLIENT_PORT_RANK} AS rank FROM clients c
        WHERE c.mac_address = '02:00:00:00:00:01'`,
    );
    const rank = (d: string, i: string) => rows.find((r) => r.device_id === id[d] && r.interface_name === i)?.rank;
    expect(rank('asw', 'ether5')).toBe(0);
    expect(rank('csw', 'Po6')).toBe(2);
    expect(rank('rtr', 'vlan10')).toBe(1);
  });

  it('goes up through the core, not the management router', async () => {
    const up = async (d: string) => (await db.query<{ to: number; via: string }>(
      `SELECT tl.to_device_id AS to, tl.from_interface AS via
         FROM topology_links tl JOIN devices d ON d.id = tl.from_device_id
         JOIN devices ud ON ud.id = tl.to_device_id
        WHERE tl.from_device_id = $1
        ORDER BY ${UPSTREAM_LINK_ORDER} LIMIT 1`, [id[d]]))[0];
    expect(await up('asw')).toEqual({ to: id.csw, via: 'bridge/Po1/sfp-sfpplus1' });
    // In-band management on the bridge: the bridge-port uplink still wins.
    expect(await up('inband')).toEqual({ to: id.csw, via: 'sfp-sfpplus1' });
    // Management address on a VLAN over the management port.
    expect(await up('vlanmgmt')).toEqual({ to: id.csw, via: 'sfp-sfpplus1' });
  });

  it('still takes the spanning-tree root port first', async () => {
    await db.query(`UPDATE topology_links SET stp_role = 'root' WHERE from_device_id = $1 AND from_interface = 'ether49'`, [id.asw]);
    const r = await db.query<{ via: string }>(
      `SELECT tl.from_interface AS via FROM topology_links tl JOIN devices d ON d.id = tl.from_device_id
        JOIN devices ud ON ud.id = tl.to_device_id
        WHERE tl.from_device_id = $1 ORDER BY ${UPSTREAM_LINK_ORDER} LIMIT 1`, [id.asw]);
    expect(r[0].via).toBe('ether49');
    await db.query(`UPDATE topology_links SET stp_role = NULL WHERE from_device_id = $1`, [id.asw]);
  });

  it("gives the map each device's way up, and none for the gateway (#367)", async () => {
    const { deviceWaysUp } = require('../../services/topology/wayUp') as typeof import('../../services/topology/wayUp');
    const types = await db.query<{ id: number; device_type: string }>(`SELECT id, device_type FROM devices`);
    await db.query(`UPDATE devices SET device_type = CASE WHEN id = ANY($1) THEN 'router' ELSE 'switch' END`, [[id.rtr, id.mgmt]]);
    try {
      const up = new Map((await deviceWaysUp(null)).map((w) => [w.deviceId, w]));
      expect(up.get(id.asw)).toMatchObject({ upstreamDeviceId: id.csw });
      expect(up.get(id.inband)).toMatchObject({ upstreamDeviceId: id.csw });
      expect(up.get(id.csw)).toMatchObject({ upstreamDeviceId: id.rtr });
      // The router's links lead down into its own LAN: it's the top.
      expect(up.has(id.rtr)).toBe(false);
      // Scoped like the map: a condition on the device.
      const one = await deviceWaysUp(`d.id = ${id.asw}`);
      expect(one.map((w) => w.deviceId)).toEqual([id.asw]);
    } finally {
      for (const t of types) await db.query(`UPDATE devices SET device_type = $2 WHERE id = $1`, [t.id, t.device_type]);
    }
  });

  // ── rc.4 follow-up from the reporter's site ─────────────────────────────────

  async function upstreamOf(deviceId: number) {
    return (await db.query<{ to: number; via: string }>(
      `SELECT tl.to_device_id AS to, tl.from_interface AS via
         FROM topology_links tl JOIN devices d ON d.id = tl.from_device_id
         JOIN devices ud ON ud.id = tl.to_device_id
        WHERE tl.from_device_id = $1
        ORDER BY ${UPSTREAM_LINK_ORDER} LIMIT 1`, [deviceId]))[0];
  }

  it('matches core links that carry no address by MAC, then identity, and goes up through them', async () => {
    const { resolveNeighbourDevices } = require('../../services/topology/resolveNeighbours') as typeof import('../../services/topology/resolveNeighbours');
    const dev = async (n: string, ip: string, iface: string) => (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, ip_addresses_jsonb)
       VALUES ($1, $2, 'u', 'x', $3::jsonb) RETURNING id`,
      [n, ip, JSON.stringify([{ address: `${ip}/24`, interface: iface, dynamic: false }])]))[0].id;
    // Cores managed out of band: their only address is on ether1.
    const coreA = await dev('01-CSA', '10.99.0.21', 'ether1');
    const coreB = await dev('01-CSB', '10.99.0.22', 'ether1');
    const access = await dev('01-ASW05', '10.99.0.25', 'ether49');
    const iface = (d: number, n: string, mac: string, type = 'ether', cfg: object | null = null) => db.query(
      `INSERT INTO interfaces (device_id, name, type, mac_address, config_json) VALUES ($1, $2, $3, $4, $5)`,
      [d, n, type, mac, cfg ? JSON.stringify(cfg) : null]);
    await iface(coreA, 'sfp-sfpplus7', '64:D1:54:00:00:07');
    await iface(coreB, 'ether1', '64:D1:54:00:00:B1');
    // A VRRP virtual MAC two devices share matches neither.
    await iface(coreA, 'vrrp10', '00:00:5E:00:01:0A');
    await iface(coreB, 'vrrp10', '00:00:5E:00:01:0A');
    await iface(access, 'Po1', 'AA:00:00:00:05:01', 'bond', { slaves: 'sfp-sfpplus1,sfp-sfpplus2' });
    await db.query(`INSERT INTO bridge_vlan_entries (device_id, bridge, port) VALUES ($1, 'bridge', 'Po1')`, [access]);

    const link = (fromIf: string, toIf: string, addr: string | null, ident: string | null, mac: string | null) => db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_interface, neighbor_address, neighbor_identity, neighbor_mac)
       VALUES ($1, $2, $3, $4, $5, $6)`, [access, fromIf, toIf, addr, ident, mac]);
    // As stored on the reporter's site: the management link first, the core
    // links with no address, named by the member port.
    await link('ether49', 'vlan99', '10.99.0.1', '99-MGMT-RTR01', null);
    await link('sfp-sfpplus1', 'bridge/Po7/sfp-sfpplus7', null, 'no-such-name', '64:d1:54:00:00:07');
    await link('sfp-sfpplus2', 'bridge/Po7/sfp-sfpplus7', null, '01-CSB', '02:00:00:00:99:99');
    await link('ether48', 'ether3', null, 'two-of-these', '00:00:5e:00:01:0a');

    await resolveNeighbourDevices(access);
    const to = async (fromIf: string) => (await db.query<{ to_device_id: number | null }>(
      `SELECT to_device_id FROM topology_links WHERE from_device_id = $1 AND from_interface = $2`, [access, fromIf]))[0].to_device_id;
    expect(await to('ether49')).toBe(id.mgmt);
    expect(await to('sfp-sfpplus1')).toBe(coreA);
    expect(await to('sfp-sfpplus2')).toBe(coreB);
    expect(await to('ether48')).toBeNull();

    // The member port counts as the bonded bridge port, and the management
    // port's link ranks last.
    expect(await upstreamOf(access)).toEqual({ to: coreA, via: 'sfp-sfpplus1' });
  });

  it("doesn't match by identity where two devices in the site share the name", async () => {
    const { resolveNeighbourDevices } = require('../../services/topology/resolveNeighbours') as typeof import('../../services/topology/resolveNeighbours');
    for (const ip of ['10.99.1.1', '10.99.1.2']) {
      await db.query(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('dup-name', $1, 'u', 'x')`, [ip]);
    }
    await db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_interface, neighbor_identity) VALUES ($1, 'ether40', 'ether1', 'dup-name')`, [id.asw]);
    await resolveNeighbourDevices(id.asw);
    const r = await db.query<{ to_device_id: number | null }>(
      `SELECT to_device_id FROM topology_links WHERE from_device_id = $1 AND from_interface = 'ether40'`, [id.asw]);
    expect(r[0].to_device_id).toBeNull();
  });

  it("doesn't take another platform's switch for the managed device it shares a name with", async () => {
    const { resolveNeighbourDevices } = require('../../services/topology/resolveNeighbours') as typeof import('../../services/topology/resolveNeighbours');
    // A MikroTik replacing a UniFi switch took its name, and the UniFi still answers LLDP.
    const tor = (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('reused-TOR', '10.99.2.10', 'u', 'x') RETURNING id`))[0].id;
    const link = (fromIf: string, platform: string | null, mac: string) => db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_interface, neighbor_identity, neighbor_platform, neighbor_mac)
       VALUES ($1, $2, 'Port 13', 'reused-TOR', $3, $4)`, [id.asw, fromIf, platform, mac]);
    await link('ether41', 'USW-Enterprise-24-PoE,', 'D8:B3:70:54:98:21');
    await link('ether42', 'MikroTik', '38:32:7A:0A:28:74');
    await link('ether43', null, '38:32:7A:0A:28:75');
    await resolveNeighbourDevices(id.asw);
    const to = async (fromIf: string) => (await db.query<{ to_device_id: number | null }>(
      `SELECT to_device_id FROM topology_links WHERE from_device_id = $1 AND from_interface = $2`, [id.asw, fromIf]))[0].to_device_id;
    expect(await to('ether41')).toBeNull();
    expect(await to('ether42')).toBe(tor);
    expect(await to('ether43')).toBe(tor);
  });

  it('keeps a quiet PC on its switch port overnight, and online while the router still lists it', async () => {
    const seen = (d: string, mac: string, iface: string, ageSec: number, active: boolean) => db.query(
      `INSERT INTO clients (device_id, mac_address, interface_name, active, client_type, last_seen)
       VALUES ($1, $2, $3, $4, 'wired', NOW() - make_interval(secs => $5))`, [id[d], mac, iface, active, ageSec]);
    // The switch forgot it three hours ago; the router's ARP entry is live.
    await seen('asw', '02:00:00:00:01:01', 'ether5', 3 * 3600, false);
    await seen('rtr', '02:00:00:00:01:01', 'vlan10', 30, true);
    // Seen on the switch three days ago: too old to say where it is now.
    await seen('asw', '02:00:00:00:01:02', 'ether5', 3 * 86_400, false);
    await seen('rtr', '02:00:00:00:01:02', 'vlan10', 30, true);
    // Gone everywhere.
    await seen('asw', '02:00:00:00:01:03', 'ether5', 3600, false);
    await seen('rtr', '02:00:00:00:01:03', 'vlan10', 60, false);

    const rows = await db.query<{ mac_address: string; device_id: number; interface_name: string; mac_active: boolean; mac_last_seen: Date; last_seen: Date }>(
      `WITH ${INFRA_PORTS_CTE}
       SELECT DISTINCT ON (c.mac_address) c.mac_address, c.device_id, c.interface_name, c.last_seen, ${CLIENT_MAC_COLUMNS}
         FROM clients c
        WHERE c.mac_address LIKE '02:00:00:00:01:%'
       WINDOW mac AS (PARTITION BY c.mac_address)
        ORDER BY c.mac_address, ${CLIENT_SIGHTING_ORDER}`);
    const by = Object.fromEntries(rows.map((r) => [r.mac_address, r]));
    expect([by['02:00:00:00:01:01'].device_id, by['02:00:00:00:01:01'].interface_name]).toEqual([id.asw, 'ether5']);
    expect(by['02:00:00:00:01:01'].mac_active).toBe(true);
    // Last seen is the latest sighting anywhere, not the switch's.
    expect(by['02:00:00:00:01:01'].mac_last_seen.getTime()).toBeGreaterThan(by['02:00:00:00:01:01'].last_seen.getTime());
    expect(by['02:00:00:00:01:02'].device_id).toBe(id.rtr);
    expect(by['02:00:00:00:01:03'].mac_active).toBe(false);
  });

  it('follows a client to another switch, and off one that lost power (#703)', async () => {
    const seen = (d: string, n: number, iface: string, ageSec: number, active: boolean) => db.query(
      `INSERT INTO clients (device_id, mac_address, interface_name, active, client_type, last_seen)
       VALUES ($1, $2, $3, $4, 'wired', NOW() - make_interval(secs => $5))`, [id[d], `02:00:00:00:03:0${n}`, iface, active, ageSec]);
    const bridge = (d: string, cost: number) => db.query(
      `INSERT INTO device_bridges (device_id, bridge_name, protocol_mode, root_port, root_path_cost) VALUES ($1, 'moves', 'rstp', 'ether1', $2)`, [id[d], cost]);
    for (const [d, p] of [['inband', 'ether1'], ['inband', 'ether3'], ['vlanmgmt', 'ether4'], ['mgmt', 'ether5']]) {
      await db.query(`INSERT INTO interfaces (device_id, name, type) VALUES ($1, $2, 'ether')`, [id[d], p]);
    }
    for (const [d, p] of [['vlanmgmt', 'ether4'], ['mgmt', 'ether5']]) {
      await db.query(`INSERT INTO bridge_vlan_entries (device_id, bridge, port) VALUES ($1, 'moves', $2)`, [id[d], p]);
    }
    await bridge('inband', 20_000); await bridge('vlanmgmt', 60_000);
    // 1: moved from the deeper switch to one without VLAN filtering, which hears it now.
    await seen('vlanmgmt', 1, 'ether4', 3 * 3600, false); await seen('inband', 1, 'ether3', 20, true);
    // 2: a quiet PC another switch only hears on its way up, and the router in ARP.
    await seen('vlanmgmt', 2, 'ether4', 3 * 3600, false); await seen('inband', 2, 'ether1', 20, true); await seen('rtr', 2, 'vlan10', 20, true);
    // 3: was on a switch that's off now; the router still has it. 4: gone with that switch.
    await seen('mgmt', 3, 'ether5', 3 * 3600, false); await seen('rtr', 3, 'vlan10', 20, true);
    await seen('mgmt', 4, 'ether5', 3 * 3600, false); await seen('rtr', 4, 'vlan10', 2 * 3600, false);
    await db.query(`UPDATE devices SET status = 'offline' WHERE id = $1`, [id.mgmt]);
    try {
      const p = await picks();
      expect(p['02:00:00:00:03:01']).toBe('inband/ether3');
      expect(p['02:00:00:00:03:02']).toBe('vlanmgmt/ether4');
      expect(p['02:00:00:00:03:03']).toBe('rtr/vlan10');
      expect(p['02:00:00:00:03:04']).toBe('mgmt/ether5');
    } finally {
      await db.query(`UPDATE devices SET status = 'unknown' WHERE id = $1`, [id.mgmt]);
      await db.query(`DELETE FROM clients WHERE mac_address LIKE '02:00:00:00:03:%'`);
      await db.query(`DELETE FROM device_bridges WHERE bridge_name = 'moves'`);
      await db.query(`DELETE FROM bridge_vlan_entries WHERE bridge = 'moves'`);
      await db.query(`DELETE FROM interfaces WHERE device_id IN ($1, $2, $3) AND name IN ('ether1', 'ether3', 'ether4', 'ether5')`, [id.inband, id.vlanmgmt, id.mgmt]);
    }
  });

  it("shows an offline Wi-Fi client where its access point last had it (#712)", async () => {
    const seen = (d: string, mac: string, iface: string, ageMin: number, active: boolean, wifiAgeMin: number | null) => db.query(
      `INSERT INTO clients (device_id, mac_address, interface_name, active, client_type, last_seen, wifi_seen_at)
       VALUES ($1, $2, $3, $4, 'wired', NOW() - make_interval(mins => $5), NOW() - make_interval(mins => $6))`,
      [id[d], mac, iface, active, ageMin, wifiAgeMin]);
    // Gone: the access point's row turned wired by its bridge, the router's ARP lasted longest.
    await seen('asw', '02:00:00:00:71:01', 'wifi1', 20, false, 25);
    await seen('rtr', '02:00:00:00:71:01', 'ether9', 5, false, null);
    // Roamed before it went: the last access point.
    await seen('csw', '02:00:00:00:71:02', 'wifi1', 20, false, 50);
    await seen('asw', '02:00:00:00:71:02', 'wifi1', 30, false, 30);
    // Online by wire now, on Wi-Fi an hour ago.
    await seen('asw', '02:00:00:00:71:03', 'wifi1', 60, false, 60);
    await seen('rtr', '02:00:00:00:71:03', 'ether9', 0, true, null);
    // Offline, but on Wi-Fi only days before it was last seen by wire.
    await seen('asw', '02:00:00:00:71:04', 'wifi1', 4 * 1440, false, 4 * 1440);
    await seen('rtr', '02:00:00:00:71:04', 'ether9', 5, false, null);

    const rows = await db.query<{ mac_address: string; device_id: number }>(
      `WITH ${INFRA_PORTS_CTE}
       SELECT DISTINCT ON (c.mac_address) c.mac_address, c.device_id, ${CLIENT_MAC_COLUMNS}
         FROM clients c
        WHERE c.mac_address LIKE '02:00:00:00:71:%'
       WINDOW mac AS (PARTITION BY c.mac_address)
        ORDER BY c.mac_address, ${CLIENT_PAGE_ORDER}`);
    expect(rows.map((r) => r.device_id)).toEqual([id.asw, id.asw, id.rtr, id.rtr]);
  });

  it('treats the port a linked managed neighbour is learned on as an uplink (#646)', async () => {
    // Three in a chain, each linked only by its management VLAN interface
    // ("VLAN10 ↔ VLAN10": trunks admit tagged frames only), and no spanning
    // tree to say which way is down. A Pi is on the last switch's ether2.
    const dev = async (n: string, ip: string) => (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type)
       VALUES ($1, $2, 'u', 'x', $3) RETURNING id`, [n, ip, n === 'core' ? 'router' : 'switch']))[0].id;
    const core = await dev('core', '10.98.0.10');
    const sw1 = await dev('sw1', '10.98.0.11');
    const sw2 = await dev('sw2', '10.98.0.12');
    const macs: Array<[number, string]> = [[core, '02:00:00:98:00:10'], [sw1, '02:00:00:98:00:11'], [sw2, '02:00:00:98:00:12']];
    const mac = new Map(macs);
    for (const [d, m] of macs) {
      await db.query(`INSERT INTO interfaces (device_id, name, type, mac_address) VALUES ($1, 'ether1', 'ether', $2)`, [d, m]);
    }
    const link = (a: number, b: number) => db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_device_id, to_interface)
       VALUES ($1, 'VLAN10_Server', $2, 'VLAN10_Server')`, [a, b]);
    await link(core, sw1); await link(sw1, sw2);
    const port = (d: number, p: string) =>
      db.query(`INSERT INTO bridge_vlan_entries (device_id, bridge, port) VALUES ($1, 'bridge', $2)`, [d, p]);
    await port(core, 'ether10'); await port(sw1, 'ether1'); await port(sw1, 'ether5');
    await port(sw2, 'ether1'); await port(sw2, 'ether2');
    const seen = (d: number, m: string, iface: string, ageSec: number) => db.query(
      `INSERT INTO clients (device_id, mac_address, interface_name, active, client_type, last_seen)
       VALUES ($1, $2, $3, true, 'wired', NOW() - make_interval(secs => $4))`, [d, m, iface, ageSec]);
    // Each switch's host table: the neighbours' MACs on the ports between them.
    const learned: Array<[number, number, string]> = [
      [core, sw1, 'ether10'], [core, sw2, 'ether10'], [sw1, core, 'ether1'], [sw1, sw2, 'ether5'], [sw2, core, 'ether1'], [sw2, sw1, 'ether1'],
    ];
    for (const [d, n, p] of learned) await seen(d, mac.get(n)!, p, 5);
    // The Pi, polled last on the core, so the latest sighting is the core's.
    const pi = '02:00:00:98:01:01';
    await seen(sw2, pi, 'ether2', 60); await seen(sw1, pi, 'ether5', 30); await seen(core, pi, 'ether10', 1);

    const infra = await db.query<{ device_id: number; port: string }>(`WITH ${INFRA_PORTS_CTE} SELECT device_id, port FROM infra_ports`);
    const has = (d: number, p: string) => infra.some((r) => r.device_id === d && r.port === p);
    expect(has(core, 'ether10')).toBe(true);
    expect(has(sw1, 'ether5')).toBe(true);
    expect(has(sw2, 'ether1')).toBe(true);
    expect(has(sw2, 'ether2')).toBe(false);
    Object.assign(id, { core, sw1, sw2 });
    expect(new Map(Object.entries(await picks())).get(pi)).toBe('sw2/ether2');
  });
});
