/**
 * A device's way up for alerts (D507) from the router its jump host is
 * (#567), against a real Postgres. Runs when PG_E2E_URL names a test database
 * (CI and the preflight start one); skipped otherwise. Works in a database of
 * its own.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite("upstream from the jump host's router against Postgres (#567)", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let deps: typeof import('../alertDependencies');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-upstream-jump-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_upstream_jump';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-upstream-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    deps = require('../alertDependencies');
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Every test starts from no devices, sites or jump hosts.
  beforeEach(async () => {
    await db.query(`UPDATE devices SET jump_host_id = NULL`);
    await db.query(`DELETE FROM topology_links`);
    await db.query(`DELETE FROM devices`);
    await db.query(`UPDATE sites SET default_jump_host_id = NULL`);
    await db.query(`DELETE FROM jump_hosts`);
  });

  const addDevice = async (name: string, siteId: number | null = null, status = 'online') =>
    (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id, status)
       VALUES ($1, '10.0.0.1', 'u', 'x', $2, $3) RETURNING id`, [name, siteId, status]))[0].id;
  let sites = 0;
  const addSite = async (name: string) =>
    (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [`${name} ${++sites}`]))[0].id;
  const addJumpHost = async (name: string, deviceId: number | null) =>
    (await db.query<{ id: number }>(
      `INSERT INTO jump_hosts (name, host, username, password_encrypted, device_id)
       VALUES ($1, '203.0.113.10', 'jump', 'x', $2) RETURNING id`, [name, deviceId]))[0].id;
  const route = (deviceId: number, jumpHostId: number | null) =>
    db.query(`UPDATE devices SET jump_host_id = $2 WHERE id = $1`, [deviceId, jumpHostId]);
  const link = (from: number, to: number | null, discoveredBy: string | null = null) =>
    db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, to_device_id, neighbor_identity, discovered_by)
       VALUES ($1, 'ether1', $2, 'neighbour', $3)`, [from, to, discoveredBy]);
  const upstreamOf = async (id: number) =>
    (await db.query<{ upstream_device_id: number | null }>(
      `SELECT upstream_device_id FROM devices WHERE id = $1`, [id]))[0].upstream_device_id;
  const setUpstream = (id: number, up: number | null) =>
    db.query(`UPDATE devices SET upstream_device_id = $2 WHERE id = $1`, [id, up]);

  it('with no jump hosts, keeps the way up from the topology and clears one with none', async () => {
    const core = await addDevice('core');
    const sw = await addDevice('sw');
    const lone = await addDevice('lone');
    const r = await addDevice('r');
    await link(sw, core);
    await setUpstream(lone, r);
    await deps.refreshUpstreams();
    expect(await upstreamOf(sw)).toBe(core);
    expect(await upstreamOf(lone)).toBeNull();
    expect(await upstreamOf(core)).toBeNull();
  });

  it("gives a device its own jump host's router as its way up", async () => {
    const hub = await addDevice('hub');
    const site = await addDevice('site-router');
    await route(site, await addJumpHost('hub-jump', hub));
    await deps.refreshUpstreams();
    expect(await upstreamOf(site)).toBe(hub);
    expect((await deps.upstreamChain(site)).map((u) => u.name)).toEqual(['hub']);
    expect(await deps.devicesBehind(hub)).toBe(1);
  });

  it("goes up to a remote site's router for a device in a network behind it (#711)", async () => {
    const hub = await addDevice('hub');
    const router = await addDevice('site-router');
    const inside = await addDevice('site-switch');
    const outside = await addDevice('other');
    await db.query(`UPDATE devices SET ip_address = '192.168.62.5' WHERE id = $1`, [inside]);
    const jump = await addJumpHost('hub-jump', hub);
    for (const d of [router, inside, outside]) await route(d, jump);
    await db.query(
      `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key, device_id, jump_host_id, lan_subnets)
       VALUES ('s', $1, 'wg', '10.255.0.2/24', '10.255.0.1/24', 'k', $2, $3, '{192.168.62.0/24}')`, [hub, router, jump]);
    try {
      await deps.refreshUpstreams();
      expect(await upstreamOf(inside)).toBe(router);
      expect((await deps.upstreamChain(inside)).map((u) => u.name)).toEqual(['site-router', 'hub']);
      expect(await upstreamOf(router)).toBe(hub);
      expect(await upstreamOf(outside)).toBe(hub);
    } finally {
      await db.query(`DELETE FROM remote_sites`);
    }
  });

  it("uses the site's default jump host for a device with none of its own", async () => {
    const hub = await addDevice('hub');
    const branch = await addSite('Branch');
    const sw = await addDevice('branch-sw', branch);
    await db.query(`UPDATE sites SET default_jump_host_id = $2 WHERE id = $1`, [branch, await addJumpHost('hub-jump', hub)]);
    await deps.refreshUpstreams();
    expect(await upstreamOf(sw)).toBe(hub);
  });

  it("uses a device's own jump host over the site's default, even one not linked to a router", async () => {
    const hub = await addDevice('hub');
    const branch = await addSite('Branch');
    const dev = await addDevice('branch-rtr', branch);
    await db.query(`UPDATE sites SET default_jump_host_id = $2 WHERE id = $1`, [branch, await addJumpHost('hub-jump', hub)]);
    await route(dev, await addJumpHost('plain-jump', null));
    await setUpstream(dev, hub);
    await deps.refreshUpstreams();
    expect(await upstreamOf(dev)).toBeNull();
  });

  it('keeps a way up the topology finds over the jump host', async () => {
    const hub = await addDevice('hub');
    const core = await addDevice('core');
    const sw = await addDevice('sw');
    await route(sw, await addJumpHost('hub-jump', hub));
    await link(sw, core);
    await deps.refreshUpstreams();
    expect(await upstreamOf(sw)).toBe(core);
  });

  it("uses the jump host when the topology's way up is a neighbour the manager doesn't manage", async () => {
    const hub = await addDevice('hub');
    const site = await addDevice('site-router');
    await route(site, await addJumpHost('hub-jump', hub));
    await link(site, null, 'lldp');
    await deps.refreshUpstreams();
    expect(await upstreamOf(site)).toBe(hub);
  });

  it('leaves a jump host with no router as before: no way up, so cleared', async () => {
    const r = await addDevice('r');
    const dev = await addDevice('dev');
    await route(dev, await addJumpHost('plain-jump', null));
    await setUpstream(dev, r);
    await deps.refreshUpstreams();
    expect(await upstreamOf(dev)).toBeNull();
  });

  it('never makes the router its own way up through the jump host it is', async () => {
    const hub = await addDevice('hub');
    const branch = await addSite('Branch');
    await db.query(`UPDATE devices SET site_id = $2 WHERE id = $1`, [hub, branch]);
    const jump = await addJumpHost('hub-jump', hub);
    await db.query(`UPDATE sites SET default_jump_host_id = $2 WHERE id = $1`, [branch, jump]);
    await deps.refreshUpstreams();
    expect(await upstreamOf(hub)).toBeNull();
    await route(hub, jump);
    await deps.refreshUpstreams();
    expect(await upstreamOf(hub)).toBeNull();
    expect(await deps.upstreamChain(hub)).toEqual([]);
  });

  it('forgets a deleted router: the jump host keeps no link and the device no way up', async () => {
    const hub = await addDevice('hub');
    const site = await addDevice('site-router');
    const jump = await addJumpHost('hub-jump', hub);
    await route(site, jump);
    await deps.refreshUpstreams();
    expect(await upstreamOf(site)).toBe(hub);

    await db.query(`DELETE FROM devices WHERE id = $1`, [hub]);
    expect((await db.query<{ device_id: number | null }>(`SELECT device_id FROM jump_hosts WHERE id = $1`, [jump]))[0].device_id).toBeNull();
    expect(await upstreamOf(site)).toBeNull();
    await deps.refreshUpstreams();
    expect(await upstreamOf(site)).toBeNull();
  });

  // Two hubs each reached through a jump host that names the other would
  // each be the other's way up: down together, each looks behind the other.
  it('keeps one way up between two hubs whose jump hosts name each other, the lower id first', async () => {
    const a = await addDevice('hub-a');
    const b = await addDevice('hub-b');
    await route(a, await addJumpHost('to-b', b));
    await route(b, await addJumpHost('to-a', a));
    await deps.refreshUpstreams();
    expect(await upstreamOf(a)).toBe(b);
    expect(await upstreamOf(b)).toBeNull();
    expect((await deps.upstreamChain(a)).map((u) => u.name)).toEqual(['hub-b']);
    expect(await deps.upstreamChain(b)).toEqual([]);
    // Stable: a second refresh changes nothing.
    expect(await deps.refreshUpstreams()).toBe(0);
    expect(await upstreamOf(b)).toBeNull();
  });

  it("drops a jump host's way up that would lead back through the map's way up", async () => {
    const a = await addDevice('hub-a');
    const b = await addDevice('hub-b');
    await link(b, a);
    await route(a, await addJumpHost('to-b', b));
    await deps.refreshUpstreams();
    expect(await upstreamOf(b)).toBe(a);
    expect(await upstreamOf(a)).toBeNull();
  });

  it('breaks a loop of three jump hosts', async () => {
    const a = await addDevice('hub-a');
    const b = await addDevice('hub-b');
    const c = await addDevice('hub-c');
    await route(a, await addJumpHost('to-b', b));
    await route(b, await addJumpHost('to-c', c));
    await route(c, await addJumpHost('to-a', a));
    await deps.refreshUpstreams();
    expect([await upstreamOf(a), await upstreamOf(b), await upstreamOf(c)]).toEqual([b, c, null]);
    expect((await deps.upstreamChain(a)).map((u) => u.name)).toEqual(['hub-b', 'hub-c']);
  });

  it("drops a jump host's way up that would lead back through an offline device's last one", async () => {
    const a = await addDevice('hub-a');
    const b = await addDevice('hub-b', null, 'offline');
    await setUpstream(b, a);
    await route(a, await addJumpHost('to-b', b));
    await deps.refreshUpstreams();
    expect(await upstreamOf(b)).toBe(a);
    expect(await upstreamOf(a)).toBeNull();
  });

  it('leaves an offline device the way up it last had', async () => {
    const hub = await addDevice('hub');
    const other = await addDevice('other');
    const site = await addDevice('site-router', null, 'offline');
    await route(site, await addJumpHost('hub-jump', hub));
    await setUpstream(site, other);
    await deps.refreshUpstreams();
    expect(await upstreamOf(site)).toBe(other);
  });
});
