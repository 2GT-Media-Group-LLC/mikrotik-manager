/**
 * Banning after failed logins (#405), rules in utils/loginBans.
 *
 * Each failed-login line the log poll stores is counted per address, in
 * Redis (by when it arrived, not the device's clock, and shared by every poll
 * worker). Enough within the window bans the address on the preset's
 * mtm-banned list, on the device, its site, or every device, for the chosen
 * time. A device only gets the ban when:
 *
 *   - it has a rule dropping mtm-banned (the brute-force preset's): without
 *     one the entry would do nothing, and this never writes firewall rules;
 *   - the address isn't on its mtm-bf-exempt list ("never ban");
 *   - the address isn't how the manager reaches it.
 *
 * The entry carries RouterOS's own timeout, so the device lifts it itself.
 */
import { query, queryOne } from '../config/database';
import { redis } from '../config/redis';
import { decrypt } from '../utils/crypto';
import { usesApiTls } from '../utils/apiTls';
import { logSafe } from '../utils/logSafe';
import { managerAddressesFor } from '../utils/managerAddresses';
import { BANNED_LIST, BF_EXEMPT } from '../utils/firewallPresets';
import {
  LOGIN_BAN_KEY, loginBanSettings, parseLoginFailure, bannable, entryCovers, banComment, firewallPathFor,
  type LoginBanSettings, type LoginFailure,
} from '../utils/loginBans';
import { RouterOSClient } from './mikrotik/RouterOSClient';
import { routeOf } from './jumpHosts';
import type { NewLogEvent } from './mikrotik/DeviceCollector';

const BAN_MS: Record<string, number> = { '1h': 3_600_000, '1d': 86_400_000, '1w': 604_800_000 };

export type BanOutcome = 'banned' | 'already' | 'exempt' | 'no-rule' | 'unreachable';

async function settings(): Promise<LoginBanSettings> {
  const row = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [LOGIN_BAN_KEY]).catch(() => null);
  return loginBanSettings(row?.value);
}

/** The devices a ban goes on. */
async function targets(scope: LoginBanSettings['scope'], device: { id: number; site_id: number | null }): Promise<number[]> {
  if (scope === 'device') return [device.id];
  const rows = await query<{ id: number }>(
    `SELECT id FROM devices WHERE status <> 'disabled' AND NOT ssh_only AND api_port > 0
       ${scope === 'site' ? 'AND site_id IS NOT DISTINCT FROM $1' : ''}`, scope === 'site' ? [device.site_id] : []);
  return rows.map((r) => r.id);
}

/** Count one failure; returns how many are within the window. */
async function countFailure(key: string, member: string, windowMs: number): Promise<number> {
  const now = Date.now();
  const k = `loginban:${key}`;
  const r = await redis.multi()
    .zadd(k, now, member)
    .zremrangebyscore(k, 0, now - windowMs)
    .zcard(k)
    .pexpire(k, windowMs)
    .exec();
  return Number(r?.[2]?.[1] ?? 0);
}

/** Put one address on one device's ban list, when it will do something there. */
export async function banOn(deviceId: number, address: string, banTime: string, comment: string): Promise<BanOutcome> {
  const d = await queryOne<{ id: number; name: string; ip_address: string; api_port: number; api_tls: boolean | null;
    api_username: string; api_password_encrypted: string; jump_host_id: number | null }>(
    `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`, [deviceId]);
  if (!d) return 'unreachable';
  if (managerAddressesFor(deviceId).has(address)) return 'exempt';
  const c = new RouterOSClient(d.ip_address, d.api_port, d.api_username, decrypt(d.api_password_encrypted), 10_000, 20_000, usesApiTls(d), routeOf(d));
  // IPv6 addresses go on the IPv6 firewall's list of the same name, dropped by
  // the IPv6 Brute-force protection preset's rule.
  const fw = firewallPathFor(address);
  try {
    await c.connect();
    const exempt = await c.execute(`${fw}/address-list/print`, { '.proplist': 'address,disabled' }, [`?list=${BF_EXEMPT}`]);
    if (exempt.some((e) => e.disabled !== 'true' && entryCovers(e.address ?? '', address))) return 'exempt';
    const rules = [
      ...await c.execute(`${fw}/filter/print`, { '.proplist': 'action,disabled' }, [`?src-address-list=${BANNED_LIST}`]),
      ...await c.execute(`${fw}/raw/print`, { '.proplist': 'action,disabled' }, [`?src-address-list=${BANNED_LIST}`]).catch(() => []),
    ];
    if (!rules.some((r) => r.action === 'drop' && r.disabled !== 'true')) return 'no-rule';
    // RouterOS keeps an IPv6 entry as "addr/128", so compare rather than query by address.
    const listed = await c.execute(`${fw}/address-list/print`, { '.proplist': 'address' }, [`?list=${BANNED_LIST}`]);
    if (listed.some((e) => (e.address ?? '').split('/')[0].toLowerCase() === address.toLowerCase())) return 'already';
    await c.execute(`${fw}/address-list/add`, { list: BANNED_LIST, address, timeout: banTime, comment });
    await query(
      `INSERT INTO firewall_bans (device_id, address, time_left, reason, updated_at) VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (device_id, address) DO UPDATE SET time_left = EXCLUDED.time_left, reason = EXCLUDED.reason, updated_at = NOW()`,
      [deviceId, address, banTime, comment]).catch(() => {});
    return 'banned';
  } catch (err) {
    console.warn(`[login-ban] ${logSafe(d.name)}: couldn't ban ${address}: ${logSafe((err as Error).message)}`);
    return 'unreachable';
  } finally {
    c.disconnect();
  }
}

/** The log poll's newly stored lines for one device: count failed logins, ban when there are enough. */
export async function considerLoginFailures(device: { id: number; name: string; site_id: number | null }, events: NewLogEvent[]): Promise<void> {
  const found = events.map((e) => ({ e, f: parseLoginFailure(e.message) })).filter((x): x is { e: NewLogEvent; f: LoginFailure } => !!x.f);
  if (found.length === 0) return;
  const s = await settings();
  if (!s.enabled) return;
  const scopeKey = s.scope === 'device' ? `d${device.id}` : s.scope === 'site' ? `s${device.site_id ?? 0}` : 'fleet';
  const windowMs = s.windowMin * 60_000;
  const counted = new Map<string, { count: number; f: LoginFailure }>();
  for (const { e, f } of found) {
    if (!bannable(f.address, s, managerAddressesFor(device.id))) continue;
    const count = await countFailure(`${scopeKey}:${f.address}`, `${device.id}:${e.id}`, windowMs);
    counted.set(f.address, { count, f });
  }
  for (const [address, { count, f }] of counted) {
    if (count < s.failures) continue;
    // Once per ban: the same address isn't banned again until this one has run out.
    const once = await redis.set(`loginban:done:${scopeKey}:${address}`, '1', 'PX', BAN_MS[s.ban] ?? 86_400_000, 'NX').catch(() => 'OK');
    if (once !== 'OK') continue;
    const comment = banComment(count, f);
    const outcomes = await Promise.all((await targets(s.scope, device)).map(async (id) => [id, await banOn(id, address, s.ban, comment)] as const));
    const banned = outcomes.filter(([, o]) => o === 'banned').length;
    const noRule = outcomes.filter(([, o]) => o === 'no-rule').length;
    console.log(`[login-ban] ${address}: ${count} failed logins (latest on ${logSafe(device.name)} via ${f.via}); `
      + `banned on ${banned} device(s) for ${s.ban}${noRule ? `, ${noRule} without a rule dropping ${BANNED_LIST}` : ''}`);
  }
}
