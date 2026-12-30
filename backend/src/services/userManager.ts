/**
 * User Manager (#251): which devices run it, and a live read of one.
 *
 * Read live when the page asks rather than copied into the database: user
 * names, groups and RADIUS attributes stay on the device, and the page shows
 * what is true now. Only "does this device run User Manager" is stored, checked
 * once a day per device so the rest of the fleet costs nothing.
 */
import { query } from '../config/database';
import { DeviceCollector, type DeviceRow } from './mikrotik/DeviceCollector';
import { RouterOSTrapError } from './mikrotik/RouterOSClient';
import {
  pickSettings, pickUsers, pickGroups, pickRouters, pickSessions, matchNasToDevices, SESSION_FIELDS,
} from '../utils/userManager';
import { canonicalIp } from './netflow/attribution';
import { isAmbiguousWriteError } from './changeGuard/partialApply';
import type { Placed } from '../utils/nearestDevice';

export const USER_MANAGER_RECHECK_MS = 86_400_000;

/**
 * Is User Manager running on this device? True or false, or null when the
 * device couldn't be asked (a timeout says nothing).
 */
export async function probeUserManager(execute: (cmd: string) => Promise<Record<string, string>[]>): Promise<boolean | null> {
  try {
    const rows = await execute('/user-manager/print');
    return rows.some((r) => r['enabled'] === 'true' || r['enabled'] === 'yes');
  } catch (e) {
    // No such menu: the user-manager package isn't installed.
    return e instanceof RouterOSTrapError ? false : null;
  }
}

async function withCollector<T>(device: DeviceRow, fn: (c: DeviceCollector) => Promise<T>): Promise<T> {
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    return await fn(c);
  } finally {
    c.disconnect();
  }
}

export interface UserManagerView {
  settings: Record<string, string>;
  users: Record<string, string>[];
  groups: Record<string, string>[];
  routers: { row: Record<string, string>; managed_device: { id: number; name: string } | null }[];
  sessions: { active: Record<string, string>[]; recent: Record<string, string>[] };
}

/**
 * Everything the page shows, read from the device now, secrets removed. Its
 * RADIUS clients are named only when `canSee` allows the site they're in.
 */
export async function readUserManager(device: DeviceRow, canSee: (siteId: number | null) => boolean): Promise<UserManagerView> {
  const raw = await withCollector(device, async (c) => {
    const run = c.commandRunner();
    const [settings, users, groups, routers, sessions] = await Promise.all([
      run.execute('/user-manager/print'),
      run.execute('/user-manager/user/print', { detail: '' }),
      run.execute('/user-manager/user/group/print', { detail: '' }),
      run.execute('/user-manager/router/print', { detail: '' }),
      // Only the fields shown, so a long history stays small on the wire.
      run.execute('/user-manager/session/print', { '.proplist': SESSION_FIELDS.join(',') }, [], { timeoutMs: 30_000 }),
    ]);
    return { settings, users, groups, routers, sessions };
  });

  const managed = await query<{ id: number; name: string; site_id: number | null; jump_host_id: number | null; ip_address: string; ip_addresses_jsonb: { address?: string }[] | null }>(
    `SELECT id, name, site_id, jump_host_id, ip_address, ip_addresses_jsonb FROM devices ORDER BY id`);
  const addresses = managed.map((d) => ({
    id: d.id,
    name: d.name.trim(),
    site_id: d.site_id,
    jump_host_id: d.jump_host_id,
    addresses: [d.ip_address, ...(d.ip_addresses_jsonb ?? []).map((a) => (a.address || '').split('/')[0])]
      .filter(Boolean).map((a) => canonicalIp(a)),
  }));
  const routers = pickRouters(raw.routers);
  const nas = matchNasToDevices(routers, addresses, device as Placed, canSee);
  return {
    settings: pickSettings(raw.settings[0]),
    users: pickUsers(raw.users),
    groups: pickGroups(raw.groups),
    routers: routers.map((r) => ({ row: r, managed_device: nas.get(r['.id']) ?? null })),
    sessions: pickSessions(raw.sessions),
  };
}

/**
 * Remove a session record: for one left open because the device never sent
 * its accounting stop, which can block a user limited to one session.
 */
export async function removeSession(device: DeviceRow, id: string): Promise<void> {
  await withCollector(device, async (c) => {
    await c.commandRunner().execute('/user-manager/session/remove', { numbers: id });
  });
}

// ─── Writes (#360) ───────────────────────────────────────────────────────────

/** Add a user, or change one (`id`); fields are RouterOS names (parseUmUser). */
export async function saveUser(device: DeviceRow, id: string | null, fields: Record<string, string>): Promise<void> {
  await withCollector(device, async (c) => {
    const run = c.commandRunner();
    if (id) await run.execute('/user-manager/user/set', { numbers: id, ...fields });
    else await run.execute('/user-manager/user/add', fields);
  });
}

export async function removeUser(device: DeviceRow, id: string): Promise<void> {
  await withCollector(device, async (c) => {
    await c.commandRunner().execute('/user-manager/user/remove', { numbers: id });
  });
}

/**
 * User Manager's entry for a device that authenticates against it
 * (/user-manager/router). No `secret` when the login may not read it: without
 * the sensitive policy RouterOS prints asterisks instead.
 */
export interface UmRouterEntry { id: string; secret: string | undefined }

const routerAt = (rows: Record<string, string>[], address: string): UmRouterEntry | null => {
  const r = rows.find((x) => x['.id'] && (x['address'] || '').split('/')[0] === address);
  if (!r) return null;
  const secret = r['shared-secret'];
  return { id: r['.id'], secret: secret && /^\*+$/.test(secret) ? undefined : secret };
};

/** The entry User Manager has for RADIUS requests from `address`, or null. */
export async function readRouter(device: DeviceRow, address: string): Promise<UmRouterEntry | null> {
  return withCollector(device, async (c) => routerAt(await c.commandRunner().execute('/user-manager/router/print', { detail: '' }), address));
}

/** A device's RADIUS server at `address`, or undefined. Throws when the device doesn't say. */
export async function radiusServerAt(c: DeviceCollector, address: string): Promise<Record<string, string> | undefined> {
  return (await c.commandRunner().execute('/radius/print', { detail: '' })).find((r) => (r['address'] || '') === address);
}

/** Whether a device's RADIUS server at `address` has `secret`, read now. Throws when it can't be told. */
export async function hasRadiusSecret(device: DeviceRow, address: string, secret: string): Promise<boolean> {
  const row = await withCollector(device, (c) => radiusServerAt(c, address));
  if (row && (!row['secret'] || /^\*+$/.test(row['secret']))) throw new Error('its secret could not be read');
  return row?.['secret'] === secret;
}

export interface RouterSecretChange {
  result: 'added' | 'updated';
  /** Put User Manager back as it was: for when the other end didn't take the new secret. */
  undo: () => Promise<void>;
}

/**
 * Make User Manager accept RADIUS requests from `address` with `secret`: the
 * `existing` entry there (readRouter) gets the new secret, or one is added.
 */
export async function setRouterSecret(
  device: DeviceRow, existing: UmRouterEntry | null, name: string, address: string, secret: string,
): Promise<RouterSecretChange> {
  const undo = () => withCollector(device, async (c) => {
    const run = c.commandRunner();
    const now = routerAt(await run.execute('/user-manager/router/print', { detail: '' }), address);
    // Gone, or given another secret meanwhile: not this change's any more.
    if (!now || (now.secret !== undefined && now.secret !== secret)) return;
    if (!existing) {
      await run.execute('/user-manager/router/remove', { numbers: now.id });
      return;
    }
    if (existing.secret === undefined) throw new Error('its earlier secret could not be read');
    await run.execute('/user-manager/router/set', { numbers: now.id, 'shared-secret': existing.secret });
  });
  try {
    await withCollector(device, async (c) => {
      const run = c.commandRunner();
      if (existing) await run.execute('/user-manager/router/set', { numbers: existing.id, 'shared-secret': secret });
      else await run.execute('/user-manager/router/add', { name: name.slice(0, 64), address, 'shared-secret': secret });
    });
  } catch (e) {
    // No answer doesn't mean it wasn't written.
    if (isAmbiguousWriteError(e)) await undo().catch(() => undefined);
    throw e;
  }
  return { result: existing ? 'updated' : 'added', undo };
}
