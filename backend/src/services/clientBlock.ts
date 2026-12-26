/**
 * Block a client across a site, for a while or until unblocked.
 *
 * Two places, because a client gets in through either:
 *   - the router it goes up through: a raw drop on its MAC, ahead of
 *     connection tracking, so fasttracked connections stop too (IPv4 and
 *     IPv6);
 *   - every wireless device in the site: an access-list reject on its MAC
 *     (wifi, legacy wireless, legacy CAPsMAN), then it's disconnected so it
 *     has to associate again and is turned away.
 *
 * Every entry carries the comment "mtm-block <mac>", which is how it is
 * found and removed again; ids are never trusted across time. A timed block
 * is lifted by the manager (liftExpiredBlocks), since access lists have no
 * expiry of their own.
 *
 * Not covered: traffic between two clients on the same switch or bridge
 * (switched in hardware, it never reaches a firewall), and wired clients in a
 * site with no MikroTik router.
 */
import { query, queryOne } from '../config/database';
import { DeviceCollector, type DeviceRow } from './mikrotik/DeviceCollector';
import type { RouterOSClient } from './mikrotik/RouterOSClient';
import { withSafeApply, type GuardDevice } from './changeGuard/ChangeGuard';
import { tryDeviceLock } from './changeGuard/deviceLock';
import { previewContext } from '../utils/previewContext';
import { clientPath } from './topology/clientPath';
import { INFRA_MAC } from '../utils/clientPorts';
import { logSafe } from '../utils/logSafe';
import { managerAddressesFor } from '../utils/managerAddresses';

export const blockComment = (mac: string): string => `mtm-block ${mac}`;

type Role = 'router' | 'wireless';

export interface BlockTarget {
  device_id: number;
  name: string;
  roles: Role[];
}

export interface BlockDeviceResult {
  device_id: number;
  name: string;
  ok: boolean;
  /** Menus written to (or found already there). */
  menus: string[];
  error?: string;
  /** For the router: Change Guard's outcome, when it says more than "confirmed". */
  guard_note?: string;
}

export interface ClientBlock {
  id: number;
  mac: string;
  site_id: number | null;
  until: string | null;
  reason: string | null;
  created_by: string | null;
  created_at: string;
  devices: BlockDeviceResult[];
}

/** Where each role writes, and what it writes. */
const ROUTER_MENUS = ['/ip/firewall/raw', '/ipv6/firewall/raw'];
const ACCESS_MENUS = ['/interface/wifi/access-list', '/interface/wireless/access-list', '/caps-man/access-list'];

function entryFor(menu: string, mac: string): Record<string, string> {
  const m = mac.toUpperCase();
  if (menu.endsWith('/firewall/raw')) return { chain: 'prerouting', 'src-mac-address': m, action: 'drop' };
  if (menu === '/interface/wireless/access-list') return { 'mac-address': m, authentication: 'no', forwarding: 'no' };
  return { 'mac-address': m, action: 'reject' };
}

interface TargetDevice extends DeviceRow {
  wifi_role: string | null;
  wifi_package: string | null;
  capsman_flavor: string | null;
}

/** The access-list menus a wireless device is likely to have; ones it lacks are skipped. */
function accessMenusFor(d: Pick<TargetDevice, 'wifi_package' | 'capsman_flavor'>): string[] {
  const out: string[] = [];
  if (d.wifi_package === 'wifi') out.push('/interface/wifi/access-list');
  if (d.wifi_package === 'wireless') out.push('/interface/wireless/access-list');
  if (d.capsman_flavor === 'legacy') out.push('/caps-man/access-list');
  return out.length ? out : ACCESS_MENUS;
}

/** Why this MAC must not be blocked, or null. */
export async function blockRefusal(mac: string): Promise<string | null> {
  const infra = await queryOne<{ n: number }>(
    `SELECT 1 AS n FROM (SELECT $1::text AS mac_address) c WHERE ${INFRA_MAC}`, [mac]).catch(() => null);
  if (infra) {
    return 'This MAC belongs to network equipment (a managed device, a router or access point its neighbours report, or a '
      + 'VRRP address). Blocking it could cut off everything behind it, the manager included.';
  }
  return null;
}

/** The site a client is in, and where its block goes. */
export async function blockTargets(mac: string): Promise<{ siteId: number | null; targets: BlockTarget[]; notes: string[] }> {
  const seen = await queryOne<{ device_id: number; site_id: number | null; device_type: string | null }>(
    `SELECT c.device_id, d.site_id, d.device_type
       FROM clients c JOIN devices d ON d.id = c.device_id
      WHERE LOWER(c.mac_address) = $1
      ORDER BY c.active DESC, c.last_seen DESC NULLS LAST
      LIMIT 1`, [mac]);
  if (!seen) return { siteId: null, targets: [], notes: [] };
  const siteId = seen.site_id;
  const notes: string[] = [];

  // The router it goes up through, as Limit this client finds it.
  let routerId: number | null = seen.device_type === 'router' ? seen.device_id : null;
  if (routerId == null) {
    const path = await clientPath(seen.device_id, () => true).catch(() => []);
    routerId = path.find((h) => h.managed && h.device_type === 'router' && h.device_id != null)?.device_id ?? null;
  }
  if (routerId == null) {
    routerId = (await queryOne<{ id: number }>(
      `SELECT id FROM devices WHERE device_type = 'router' AND site_id IS NOT DISTINCT FROM $1 AND status = 'online'
          AND NOT ssh_only ORDER BY id LIMIT 1`, [siteId]))?.id ?? null;
  }
  if (routerId == null) notes.push('No MikroTik router manages this site, so only Wi-Fi is blocked: a wired client keeps its connection.');

  const rows = await query<{ id: number; name: string; device_type: string | null; wifi_role: string | null }>(
    `SELECT id, name, device_type, wifi_role FROM devices
      WHERE site_id IS NOT DISTINCT FROM $1 AND NOT ssh_only AND status <> 'disabled' AND NOT COALESCE(force_add_pending, FALSE)
        AND (id = $2 OR wifi_role IN ('standalone', 'controller', 'cap'))
      ORDER BY (id = $2) DESC, name`, [siteId, routerId ?? -1]);
  const targets = rows.map((r) => ({
    device_id: r.id,
    name: r.name,
    roles: [
      ...(r.id === routerId ? ['router' as const] : []),
      ...(r.wifi_role && ['standalone', 'controller', 'cap'].includes(r.wifi_role) ? ['wireless' as const] : []),
    ],
  }));
  if (!targets.some((t) => t.roles.includes('wireless'))) notes.push('No access point or CAPsMAN controller is managed in this site.');
  return { siteId, targets, notes };
}

/** Add `params` at the top of `menu` unless an entry with this comment is there. False when the menu doesn't exist. */
async function addFirst(c: RouterOSClient, menu: string, comment: string, params: Record<string, string>): Promise<boolean> {
  let rows: Record<string, string>[];
  try {
    rows = await c.execute(`${menu}/print`, { '.proplist': '.id,comment,dynamic' });
  } catch {
    return false; // no such menu on this device
  }
  if (rows.some((r) => r['comment'] === comment)) return true;
  const first = rows.find((r) => r['dynamic'] !== 'true')?.['.id'];
  await c.execute(`${menu}/add`, { ...params, comment, ...(first ? { 'place-before': first } : {}) });
  return true;
}

/** Remove this MAC's entries from every menu that has them; returns the menus they were in. */
async function removeAll(c: RouterOSClient, comment: string): Promise<string[]> {
  const from: string[] = [];
  for (const menu of [...ROUTER_MENUS, ...ACCESS_MENUS]) {
    const rows = await c.execute(`${menu}/print`, { '.proplist': '.id,comment' }).catch(() => null);
    if (!rows) continue;
    for (const r of rows) {
      if (r['comment'] !== comment || !r['.id']) continue;
      await c.execute(`${menu}/remove`, { '.id': r['.id'] });
      if (!from.includes(menu)) from.push(menu);
    }
  }
  return from;
}

/**
 * On the router, refuse when the MAC is the router's own way out: its default
 * gateway, or an address the manager reaches it from. A client can't be either.
 */
async function routerRefusal(c: RouterOSClient, mac: string, managerAddrs: ReadonlySet<string>): Promise<string | null> {
  const arp = await c.execute('/ip/arp/print', { '.proplist': 'address,mac-address' }, [`?mac-address=${mac.toUpperCase()}`]).catch(() => []);
  const addrs = new Set(arp.map((r) => r['address']).filter(Boolean));
  if (addrs.size === 0) return null;
  for (const a of managerAddrs) if (addrs.has(a)) return `${a} has this MAC, and it is where the manager reaches the router from.`;
  const routes = await c.execute('/ip/route/print', { '.proplist': 'gateway,immediate-gw' }, ['?dst-address=0.0.0.0/0', '?active=true']).catch(() => []);
  for (const r of routes) {
    const gw = (r['immediate-gw'] || r['gateway'] || '').split('%')[0];
    if (gw && addrs.has(gw)) return `${gw} has this MAC, and it is the router's default gateway.`;
  }
  return null;
}

async function deviceRow(id: number): Promise<TargetDevice | null> {
  return queryOne<TargetDevice>(`SELECT * FROM devices WHERE id = $1`, [id]);
}

/** Run `fn` on a connected collector, holding the device's write lock. */
async function onDevice<T>(d: DeviceRow, fn: (c: RouterOSClient) => Promise<T>): Promise<T> {
  const unlock = previewContext() ? () => {} : await tryDeviceLock(d.id);
  if (!unlock) throw new Error('another change to this device is in progress; try again in a minute');
  const col = new DeviceCollector(d);
  try {
    await col.connect();
    return await fn(col.session());
  } finally {
    try { col.disconnect(); } catch { /* gone */ }
    unlock();
  }
}

async function blockOn(t: BlockTarget, mac: string, userId: number | null): Promise<BlockDeviceResult> {
  const d = await deviceRow(t.device_id);
  const res: BlockDeviceResult = { device_id: t.device_id, name: t.name, ok: false, menus: [] };
  if (!d) return { ...res, error: 'device not found' };
  const comment = blockComment(mac);
  const write = async (c: RouterOSClient) => {
    if (t.roles.includes('router')) {
      const refusal = await routerRefusal(c, mac, managerAddressesFor(d.id));
      if (refusal) throw new Error(`not blocked on the router: ${refusal}`);
      for (const menu of ROUTER_MENUS) if (await addFirst(c, menu, comment, entryFor(menu, mac))) res.menus.push(menu);
    }
    if (t.roles.includes('wireless')) {
      for (const menu of accessMenusFor(d)) if (await addFirst(c, menu, comment, entryFor(menu, mac))) res.menus.push(menu);
    }
  };
  try {
    if (t.roles.includes('router') && !previewContext()) {
      // The one write that could reach management: Change Guard watches it,
      // and takes the device's lock itself.
      const col = new DeviceCollector(d);
      try {
        const out = await withSafeApply(d as unknown as GuardDevice,
          { kind: 'client.block', summary: `Block client ${mac}`, userId },
          async () => { await col.connect(); await write(col.session()); });
        if (out.autoReverting) res.guard_note = 'The router stopped answering after the change and is restoring itself; the block was not kept.';
        else if (out.unprotectedReason) res.guard_note = `Applied without auto-revert: ${out.unprotectedReason}`;
        if (out.autoReverting) return { ...res, error: res.guard_note };
      } finally {
        try { col.disconnect(); } catch { /* gone */ }
      }
    } else {
      await onDevice(d, write);
    }
    if (res.menus.length === 0) return { ...res, error: 'no firewall or access list to write to on this device' };
    return { ...res, ok: true };
  } catch (err) {
    return { ...res, error: (err as Error).message };
  }
}

/** Disconnect the client from the Wi-Fi it is on now, so it meets the access list. */
async function kick(mac: string, deviceIds: number[]): Promise<void> {
  const where = await query<{ device_id: number }>(
    `SELECT DISTINCT device_id FROM clients
      WHERE LOWER(mac_address) = $1 AND client_type = 'wireless' AND active`, [mac]).catch(() => []);
  // CAPsMAN reports through the controller: kick there too.
  const ids = [...new Set([...where.map((w) => w.device_id), ...deviceIds])];
  for (const id of ids) {
    const d = await deviceRow(id);
    if (!d) continue;
    const c = new DeviceCollector(d);
    try {
      await c.connect();
      await c.disconnectWirelessClient(mac);
    } catch { /* best effort: it is turned away at its next association */ } finally {
      try { c.disconnect(); } catch { /* gone */ }
    }
  }
}

export async function activeBlock(mac: string): Promise<ClientBlock | null> {
  return queryOne<ClientBlock>(
    `SELECT id, mac, site_id, until, reason, created_by, created_at, devices
       FROM client_blocks WHERE mac = $1 AND lifted_at IS NULL`, [mac]);
}

export async function blockClient(mac: string, opts: { until: Date | null; reason: string | null; username: string | null; userId: number | null }): Promise<{ block: ClientBlock | null; results: BlockDeviceResult[]; notes: string[] }> {
  const { siteId, targets, notes } = await blockTargets(mac);
  const results: BlockDeviceResult[] = [];
  for (const t of targets) results.push(await blockOn(t, mac, opts.userId));

  const wireless = results.filter((r) => r.ok && r.menus.some((m) => m.includes('access-list'))).map((r) => r.device_id);
  if (!previewContext() && wireless.length) await kick(mac, wireless);

  if (!results.some((r) => r.ok)) return { block: null, results, notes };
  // One active block per MAC: a second block updates it.
  await query(
    `INSERT INTO client_blocks (mac, site_id, until, reason, created_by, devices)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (mac) WHERE lifted_at IS NULL
     DO UPDATE SET until = EXCLUDED.until, reason = EXCLUDED.reason, devices = EXCLUDED.devices`,
    [mac, siteId, opts.until, opts.reason, opts.username, JSON.stringify(results)]);
  if (!previewContext()) console.log(`[client-block] ${logSafe(mac)} blocked by ${logSafe(opts.username ?? '?')} until ${opts.until?.toISOString() ?? 'unblocked'}: `
    + results.map((r) => `${r.name} ${r.ok ? 'ok' : 'failed'}`).join(', '));
  return { block: await activeBlock(mac), results, notes };
}

/** Lift a block: every device it was written to, and any in the site that has the comment now. */
export async function unblockClient(mac: string, username: string | null): Promise<{ results: BlockDeviceResult[] }> {
  const block = await activeBlock(mac);
  const { targets } = await blockTargets(mac);
  const ids = new Map<number, string>();
  for (const r of block?.devices ?? []) ids.set(r.device_id, r.name);
  for (const t of targets) ids.set(t.device_id, t.name);
  const results: BlockDeviceResult[] = [];
  for (const [id, name] of ids) {
    const d = await deviceRow(id);
    if (!d) continue;
    try {
      const menus = await onDevice(d, (c) => removeAll(c, blockComment(mac)));
      results.push({ device_id: id, name, ok: true, menus });
    } catch (err) {
      results.push({ device_id: id, name, ok: false, menus: [], error: (err as Error).message });
    }
  }
  const failed = results.filter((r) => !r.ok);
  if (block && failed.length === 0) {
    await query(`UPDATE client_blocks SET lifted_at = NOW(), lifted_by = $2 WHERE id = $1`, [block.id, username]);
  } else if (block) {
    // Keep it, so the next try (or the expiry job) finishes the job.
    await query(`UPDATE client_blocks SET devices = $2 WHERE id = $1`, [block.id, JSON.stringify(failed)]);
  }
  if (!previewContext()) console.log(`[client-block] ${logSafe(mac)} unblocked by ${logSafe(username ?? '?')}: `
    + results.map((r) => `${r.name} ${r.ok ? 'ok' : 'failed'}`).join(', '));
  return { results };
}

/** Lift timed blocks that have run out. Called by the poller every minute. */
export async function liftExpiredBlocks(): Promise<number> {
  const due = await query<{ mac: string }>(
    `SELECT mac FROM client_blocks WHERE lifted_at IS NULL AND until IS NOT NULL AND until <= NOW()`).catch(() => []);
  let lifted = 0;
  for (const b of due) {
    const { results } = await unblockClient(b.mac, 'expired');
    if (results.every((r) => r.ok)) lifted++;
  }
  return lifted;
}

export async function listBlocks(siteIds: number[] | null): Promise<(ClientBlock & { name: string | null })[]> {
  return query(
    `SELECT b.id, b.mac, b.site_id, b.until, b.reason, b.created_by, b.created_at, b.devices,
            (SELECT COALESCE(c.custom_name, c.hostname) FROM clients c
               JOIN devices d ON d.id = c.device_id AND d.site_id IS NOT DISTINCT FROM b.site_id
              WHERE LOWER(c.mac_address) = b.mac AND COALESCE(c.custom_name, c.hostname) IS NOT NULL
              ORDER BY c.last_seen DESC NULLS LAST LIMIT 1) AS name
       FROM client_blocks b
      WHERE b.lifted_at IS NULL ${siteIds ? 'AND b.site_id = ANY($1::int[])' : ''}
      ORDER BY b.created_at DESC`, siteIds ? [siteIds] : []);
}
