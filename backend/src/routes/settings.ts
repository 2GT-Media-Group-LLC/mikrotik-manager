import { Router } from 'express';
import { encryptionStatus, reencryptAll } from '../services/encryptedData';
import { encryptionKeyInfo, encryptionKeyMissing, rotateEncryptionKey, retireOldEncryptionKeys } from '../utils/secrets';
import { endAllSessions, forgetSessionAccount } from '../utils/sessionState';
import bcrypt from 'bcryptjs';
import { query, queryOne, transaction } from '../config/database';
import { requireAuth, requireAdmin, requireSettingsRead, canReadSettings } from '../middleware/auth';
import { netflowCollector } from '../services/netflow/NetflowCollector';
import { validatePassword } from '../utils/passwordPolicy';
import { OIDC_SETTINGS_KEY } from '../services/oidc/oidcConfig';
import { SITE_WIFI_INSTALL_KEY } from '../services/siteWifiInstall';
import { AI_SETTINGS_KEY } from '../services/mcp/settings';
import { isTimeFormat } from '../utils/timeFormat';
import { LOGIN_BAN_KEY, loginBanProblem, loginBanSettings } from '../utils/loginBans';
import { MAX_SESSION_SEARCH_SEC, MIN_SESSION_SEARCH_SEC, SESSION_SEARCH_LIMIT_KEY, isSessionSearchLimit } from '../utils/sessionSearchLimit';
import { BACKUP_CONCURRENCY_KEY, MAX_BACKUP_CONCURRENCY, isBackupConcurrency } from '../utils/fleetBackup';
import { FIREWALL_LOG_COLORS_KEY, FIREWALL_LOG_SERVICES_KEY, colorsError, servicesError } from '../utils/firewallLogSettings';
import { BACKUP_FORMATS } from '../utils/pollOverrides';
import { SATELLITE_SETTING_KEY, satelliteProblem, normalizeSatellite } from '../utils/satelliteImagery';
import { ENROLL_MINUTES_KEY, enrollMinutesProblem } from '../utils/remoteSiteEnroll';
import { clearTable, isClearable, isLockTimeout, storageInfo } from '../services/storage';
import { serverHealth } from '../services/serverHealth';
import { REMOTE_SITES_SHARED_KEY } from '../utils/remoteSiteAccess';

const router = Router();
router.use(requireAuth);

// Settings keys managed through their own dedicated (admin-only) endpoints and
// never exposed via this generic surface — the OIDC config holds an encrypted
// client secret and must only be read/written through /api/auth/oidc/config.
// The AI Connections settings hold an encrypted OAuth client secret the same way
// (GHSA-qm4w-hmcg-7rq9); they have their own admin-only endpoints too.
// Anonymous usage statistics go through /api/system/telemetry, which makes and
// deletes the install id with the switch. The Site Wi-Fi mark names this
// install's SSIDs on the APs: changed, it would disown every one of them.
const PROTECTED_SETTING_KEYS = new Set<string>([
  OIDC_SETTINGS_KEY, AI_SETTINGS_KEY, 'telemetry_enabled', 'telemetry_install_id', 'telemetry_state',
  SITE_WIFI_INSTALL_KEY,
]);

// What a viewer or a site-limited account's pages need from the settings,
// and nothing else: those accounts see only their own account in Settings,
// not how the fleet is set up (backups, polling, Change Guard, schedules...).
// Fleet admins and operators read every setting.
const EVERYONE_SETTING_KEYS = new Set<string>([
  'maps_enabled', 'docs_link_enabled', 'update_check_enabled', 'time_format_default', 'firmware_update_channel',
  FIREWALL_LOG_SERVICES_KEY, FIREWALL_LOG_COLORS_KEY,
  'spectral_scan_enabled', 'spectral_scan_interval_hours', 'ap_scan_enabled', 'ap_scan_interval_hours',
  // Whether the Devices page offers this account the remote sites (#707).
  REMOTE_SITES_SHARED_KEY,
  // The NetFlow page: an operator in a site turns NetFlow on for its devices
  // only once the collector's address is set, and sees where they send it.
  'netflow_enabled', 'netflow_collector_address', 'netflow_collector_port', 'netflow_version',
]);

// GET /api/settings
router.get('/', async (req, res) => {
  const all = canReadSettings(req.user);
  const settings = await query(`SELECT key, value FROM app_settings ORDER BY key`);
  const map: Record<string, unknown> = {};
  for (const s of settings as { key: string; value: unknown }[]) {
    if (PROTECTED_SETTING_KEYS.has(s.key)) continue;
    if (!all && !EVERYONE_SETTING_KEYS.has(s.key)) continue;
    map[s.key] = s.value;
  }
  res.json(map);
});

// PUT /api/settings
router.put('/', requireAdmin, async (req, res) => {
  const updates = req.body as Record<string, unknown>;
  if ('time_format_default' in updates && !isTimeFormat(updates['time_format_default'])) {
    return res.status(400).json({ error: 'time_format_default must be browser, 12h or 24h.' });
  }
  // Change Guard is read on every protected change; refuse values it would misread.
  if ('change_guard_mode' in updates && !['binary', 'script'].includes(String(updates['change_guard_mode']))) {
    return res.status(400).json({ error: 'change_guard_mode must be binary or script.' });
  }
  if ('change_guard_timeout_sec' in updates) {
    const t = Number(updates['change_guard_timeout_sec']);
    if (!Number.isInteger(t) || t < 60 || t > 900) {
      return res.status(400).json({ error: 'change_guard_timeout_sec must be a whole number from 60 to 900.' });
    }
  }
  if ('config_snapshot_on_change' in updates && typeof updates['config_snapshot_on_change'] !== 'boolean') {
    return res.status(400).json({ error: 'config_snapshot_on_change must be true or false.' });
  }
  // Banning after failed logins (#405).
  if (LOGIN_BAN_KEY in updates) {
    const err = loginBanProblem(updates[LOGIN_BAN_KEY]);
    if (err) return res.status(400).json({ error: err });
    updates[LOGIN_BAN_KEY] = loginBanSettings(updates[LOGIN_BAN_KEY]);
  }
  // The backup format (#641): every backup reads it.
  if ('backup_format' in updates && !(BACKUP_FORMATS as readonly unknown[]).includes(updates['backup_format'])) {
    return res.status(400).json({ error: `backup_format must be one of ${BACKUP_FORMATS.join(', ')}.` });
  }
  // How long a remote site may wait for its first handshake (#567): the expiry sweep reads it.
  if (ENROLL_MINUTES_KEY in updates) {
    const err = enrollMinutesProblem(updates[ENROLL_MINUTES_KEY]);
    if (err) return res.status(400).json({ error: err });
  }
  if (REMOTE_SITES_SHARED_KEY in updates && typeof updates[REMOTE_SITES_SHARED_KEY] !== 'boolean') {
    return res.status(400).json({ error: `${REMOTE_SITES_SHARED_KEY} must be true or false.` });
  }
  if ('change_guard_enabled' in updates && typeof updates['change_guard_enabled'] !== 'boolean') {
    return res.status(400).json({ error: 'change_guard_enabled must be true or false.' });
  }
  if ('change_guard_pre_backup' in updates && typeof updates['change_guard_pre_backup'] !== 'boolean') {
    return res.status(400).json({ error: 'change_guard_pre_backup must be true or false.' });
  }
  if (BACKUP_CONCURRENCY_KEY in updates && !isBackupConcurrency(updates[BACKUP_CONCURRENCY_KEY])) {
    return res.status(400).json({ error: `backup_concurrency must be a whole number from 1 to ${MAX_BACKUP_CONCURRENCY}.` });
  }
  if (SESSION_SEARCH_LIMIT_KEY in updates && !isSessionSearchLimit(updates[SESSION_SEARCH_LIMIT_KEY])) {
    return res.status(400).json({ error: `${SESSION_SEARCH_LIMIT_KEY} must be a whole number of seconds from ${MIN_SESSION_SEARCH_SEC} to ${MAX_SESSION_SEARCH_SEC}.` });
  }
  // Firewall Logs names and colors (#415): every viewer's page reads them.
  if (FIREWALL_LOG_SERVICES_KEY in updates) {
    const err = servicesError(updates[FIREWALL_LOG_SERVICES_KEY]);
    if (err) return res.status(400).json({ error: err });
  }
  if (FIREWALL_LOG_COLORS_KEY in updates) {
    const err = colorsError(updates[FIREWALL_LOG_COLORS_KEY]);
    if (err) return res.status(400).json({ error: err });
  }
  // Satellite imagery for floor plans: the provider and its key.
  if (SATELLITE_SETTING_KEY in updates) {
    const err = satelliteProblem(updates[SATELLITE_SETTING_KEY]);
    if (err) return res.status(400).json({ error: err });
    updates[SATELLITE_SETTING_KEY] = normalizeSatellite(updates[SATELLITE_SETTING_KEY]);
  }
  for (const [key, value] of Object.entries(updates)) {
    if (PROTECTED_SETTING_KEYS.has(key)) continue;
    await query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
      [key, JSON.stringify(value)]
    );
  }
  // Apply NetFlow listener changes immediately instead of waiting for the
  // collector's periodic settings reconcile.
  // Port names also name Traffic applications, so take them at once too.
  if (Object.keys(updates).some((k) => k.startsWith('netflow_') || k === FIREWALL_LOG_SERVICES_KEY)) {
    netflowCollector.reconcile().catch(() => {});
  }
  res.json({ message: 'Settings updated' });
});

// GET /api/settings/users
// ─── Per-site access (outside review P1-7) ──────────────────────────────────

type SiteRoleInput = { site_id: number; role: string };

/**
 * Validate `site_roles` from a request: undefined means "unchanged", an empty
 * list means fleet-wide access, otherwise each entry names an existing site
 * and one of the three roles.
 */
async function parseSiteRoles(raw: unknown): Promise<{ ok: true; value: SiteRoleInput[] | undefined } | { ok: false; error: string }> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'site_roles must be a list of { site_id, role }' };
  const out: SiteRoleInput[] = [];
  const seen = new Set<number>();
  for (const e of raw as Array<Record<string, unknown>>) {
    const siteId = Number(e?.['site_id']);
    const role = String(e?.['role'] ?? '');
    if (!Number.isSafeInteger(siteId) || siteId <= 0) return { ok: false, error: 'site_roles: invalid site_id' };
    if (!['admin', 'operator', 'viewer'].includes(role)) return { ok: false, error: 'site_roles: role must be admin, operator or viewer' };
    if (seen.has(siteId)) return { ok: false, error: 'site_roles: a site is listed twice' };
    seen.add(siteId);
    out.push({ site_id: siteId, role });
  }
  if (out.length > 0) {
    const found = await query<{ id: number }>(`SELECT id FROM sites WHERE id = ANY($1::int[])`, [out.map((e) => e.site_id)]);
    if (found.length !== out.length) return { ok: false, error: 'site_roles: a site does not exist' };
  }
  return { ok: true, value: out };
}

/** Replace a user's site roles; an empty list makes the account fleet-wide again. */
async function saveSiteRoles(userId: number, roles: SiteRoleInput[]): Promise<void> {
  await transaction(async (client) => {
    await client.query(`DELETE FROM user_site_roles WHERE user_id = $1`, [userId]);
    for (const r of roles) {
      await client.query(`INSERT INTO user_site_roles (user_id, site_id, role) VALUES ($1, $2, $3)`, [userId, r.site_id, r.role]);
    }
  });
  // Applies from the user's next request, not after the session cache expires.
  forgetSessionAccount(userId);
}

type GroupRoleInput = { group_id: number; role: string };

/** Validate `group_roles` (#306) the same way as site_roles. */
async function parseGroupRoles(raw: unknown): Promise<{ ok: true; value: GroupRoleInput[] | undefined } | { ok: false; error: string }> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'group_roles must be a list of { group_id, role }' };
  const out: GroupRoleInput[] = [];
  const seen = new Set<number>();
  for (const e of raw as Array<Record<string, unknown>>) {
    const groupId = Number(e?.['group_id']);
    const role = String(e?.['role'] ?? '');
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return { ok: false, error: 'group_roles: invalid group_id' };
    if (!['admin', 'operator', 'viewer'].includes(role)) return { ok: false, error: 'group_roles: role must be admin, operator or viewer' };
    if (seen.has(groupId)) return { ok: false, error: 'group_roles: a group is listed twice' };
    seen.add(groupId);
    out.push({ group_id: groupId, role });
  }
  if (out.length > 0) {
    const found = await query<{ id: number }>(`SELECT id FROM site_groups WHERE id = ANY($1::int[])`, [out.map((e) => e.group_id)]);
    if (found.length !== out.length) return { ok: false, error: 'group_roles: a group does not exist' };
  }
  return { ok: true, value: out };
}

/** Replace a user's group roles. */
async function saveGroupRoles(userId: number, roles: GroupRoleInput[]): Promise<void> {
  await transaction(async (client) => {
    await client.query(`DELETE FROM user_group_roles WHERE user_id = $1`, [userId]);
    for (const r of roles) {
      await client.query(`INSERT INTO user_group_roles (user_id, group_id, role) VALUES ($1, $2, $3)`, [userId, r.group_id, r.role]);
    }
  });
  forgetSessionAccount(userId);
}

const USER_COLUMNS = `u.id, u.username, u.email, u.role, u.topology_only, u.auth_provider, u.created_at,
  COALESCE(
    (SELECT json_agg(json_build_object('site_id', usr.site_id, 'site_name', s.name, 'role', usr.role) ORDER BY s.name)
       FROM user_site_roles usr JOIN sites s ON s.id = usr.site_id WHERE usr.user_id = u.id),
    '[]'::json) AS site_roles,
  COALESCE(
    (SELECT json_agg(json_build_object('group_id', ugr.group_id, 'group_name', g.name, 'role', ugr.role) ORDER BY g.name)
       FROM user_group_roles ugr JOIN site_groups g ON g.id = ugr.group_id WHERE ugr.user_id = u.id),
    '[]'::json) AS group_roles`;

router.get('/users', requireSettingsRead, async (_req, res) => {
  const users = await query(`SELECT ${USER_COLUMNS} FROM users u ORDER BY u.username`);
  res.json(users);
});

// POST /api/settings/users
router.post('/users', requireAdmin, async (req, res) => {
  const { username, password } = req.body;
  // 'topology' (D85) is a viewer that sees only the topology map.
  const asked = String(req.body.role ?? 'viewer');
  const topologyOnly = asked === 'topology';
  const role = topologyOnly ? 'viewer' : asked;
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password required' });
  }
  const pwError = validatePassword(password);
  if (pwError) {
    return res.status(400).json({ error: pwError });
  }
  const validRoles = ['admin', 'operator', 'viewer'];
  if (!validRoles.includes(role)) {
    return res.status(400).json({ error: 'Invalid role. Must be admin, operator, viewer or topology' });
  }

  const siteRoles = await parseSiteRoles(req.body.site_roles);
  if (!siteRoles.ok) return res.status(400).json({ error: siteRoles.error });
  const groupRoles = await parseGroupRoles(req.body.group_roles);
  if (!groupRoles.ok) return res.status(400).json({ error: groupRoles.error });

  const existing = await queryOne(`SELECT id FROM users WHERE username = $1`, [username]);
  if (existing) return res.status(409).json({ error: 'Username already exists' });

  const hash = await bcrypt.hash(password, 12);
  const rows = await query<{ id: number }>(
    `INSERT INTO users (username, password_hash, role, topology_only) VALUES ($1,$2,$3,$4) RETURNING id`,
    [username, hash, role, topologyOnly]
  );
  if (siteRoles.value && siteRoles.value.length > 0) await saveSiteRoles(rows[0].id, siteRoles.value);
  if (groupRoles.value && groupRoles.value.length > 0) await saveGroupRoles(rows[0].id, groupRoles.value);
  const created = await queryOne(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1`, [rows[0].id]);
  return res.status(201).json(created);
});

// PUT /api/settings/users/:id - update role and/or reset password
router.put('/users/:id', requireAdmin, async (req, res) => {
  const userId = parseInt(req.params.id);
  const { password } = req.body;
  // 'topology' (D85): a viewer that sees only the topology map. Any other role clears it.
  const asked: string | undefined = req.body.role ? String(req.body.role) : undefined;
  const topologyOnly = asked === undefined ? undefined : asked === 'topology';
  const role = topologyOnly ? 'viewer' : asked;

  const existing = await queryOne<{ id: number; role: string; topology_only: boolean }>(
    `SELECT id, role, topology_only FROM users WHERE id = $1`,
    [userId]
  );
  if (!existing) return res.status(404).json({ error: 'User not found' });

  // Cannot demote yourself
  if (userId === req.user!.userId && role && role !== 'admin') {
    return res.status(400).json({ error: 'Cannot change your own role away from admin' });
  }
  const siteRoles = await parseSiteRoles(req.body.site_roles);
  if (!siteRoles.ok) return res.status(400).json({ error: siteRoles.error });
  const groupRoles = await parseGroupRoles(req.body.group_roles);
  if (!groupRoles.ok) return res.status(400).json({ error: groupRoles.error });
  // Nor limit yourself to particular sites or groups, which would end your fleet administration.
  if (userId === req.user!.userId && ((siteRoles.value?.length ?? 0) > 0 || (groupRoles.value?.length ?? 0) > 0)) {
    return res.status(400).json({ error: 'Cannot limit your own account to particular sites' });
  }

  const validRoles = ['admin', 'operator', 'viewer'];
  if (role && !validRoles.includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }

  let pwHash: string | null = null;
  if (password) {
    const pwError = validatePassword(password);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }
    pwHash = await bcrypt.hash(password, 12);
  }
  if (role) {
    await query(`UPDATE users SET role = $1, topology_only = $3 WHERE id = $2`, [role, userId, !!topologyOnly]);
  }
  if (pwHash) {
    await query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [pwHash, userId]);
  }
  // A new role or a reset password ends the account's existing sessions, so a
  // demoted or compromised account loses access now rather than within 24
  // hours (outside review P2-1). Changing your own ends yours too.
  if (pwHash || (role && (role !== existing.role || !!topologyOnly !== !!existing.topology_only))) {
    await endAllSessions(userId);
  }

  if (siteRoles.value !== undefined) await saveSiteRoles(userId, siteRoles.value);
  if (groupRoles.value !== undefined) await saveGroupRoles(userId, groupRoles.value);

  const updated = await queryOne(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1`, [userId]);
  return res.json(updated);
});

// ─── Encryption key (outside review P2-29) ───────────────────────────────────

async function encryptionOverview() {
  const locations = await encryptionStatus(true);
  const totals = locations.reduce(
    (t, l) => ({ current: t.current + l.current, old: t.old + l.old, unreadable: t.unreadable + l.unreadable }),
    { current: 0, old: 0, unreadable: 0 });
  const info = encryptionKeyInfo();
  const missing = encryptionKeyMissing();
  return {
    source: info.source === 'generated' ? 'persisted' : info.source,
    key_id: info.keyId,
    saved_previous_keys: info.savedPreviousKeys,
    env_previous_keys: info.envPreviousKeys,
    key_missing: missing,
    locations,
    totals,
    can_rotate: info.source !== 'env' && !missing && totals.unreadable === 0,
    // Old keys can go once nothing stored needs them.
    can_retire: info.savedPreviousKeys > 0 && totals.old === 0 && totals.unreadable === 0,
  };
}

// GET /api/settings/encryption — which key protects stored credentials, and how much is under it.
router.get('/encryption', requireSettingsRead, async (_req, res) => {
  res.json(await encryptionOverview());
});

// POST /api/settings/encryption/rotate — switch to a new key, keeping the old
// one until everything is re-encrypted under the new one.
router.post('/encryption/rotate', requireAdmin, async (_req, res) => {
  try {
    const before = await encryptionStatus(true);
    if (before.some((l) => l.unreadable > 0)) {
      return res.status(409).json({ error: 'Some stored values cannot be decrypted with any known key. Resolve that before rotating.' });
    }
    const { keyId: newKeyId } = rotateEncryptionKey();
    const result = await reencryptAll();
    return res.json({ message: `Switched to key ${newKeyId} and re-encrypted ${result.rewritten} stored value(s).`, ...result, ...(await encryptionOverview()) });
  } catch (err) {
    return res.status(400).json({ error: (err as Error).message });
  }
});

// POST /api/settings/encryption/reencrypt — move anything still under an older key forward.
router.post('/encryption/reencrypt', requireAdmin, async (_req, res) => {
  const result = await reencryptAll();
  res.json({ message: `Re-encrypted ${result.rewritten} stored value(s).`, ...result, ...(await encryptionOverview()) });
});

// POST /api/settings/encryption/retire — forget older keys once nothing needs them.
router.post('/encryption/retire', requireAdmin, async (_req, res) => {
  const overview = await encryptionOverview();
  if (!overview.can_retire) {
    return res.status(409).json({ error: 'Older keys are still needed, or there are none to retire.' });
  }
  const dropped = retireOldEncryptionKeys();
  return res.json({ message: `Retired ${dropped} older key(s).`, ...(await encryptionOverview()) });
});

// GET /api/settings/storage: how full the disk is, and what takes the room in the database (#771)
router.get('/storage', requireSettingsRead, async (_req, res) => {
  res.json(await storageInfo());
});

// GET /api/settings/health: CPU, memory, swap and disk over the last hour (#771)
router.get('/health', requireSettingsRead, (_req, res) => {
  res.json(serverHealth());
});

// POST /api/settings/storage/clear { what: 'sessions' | 'destinations' }: empty
// that history, for every site, and give its space back to the disk.
router.post('/storage/clear', requireAdmin, async (req, res) => {
  const what = (req.body as { what?: unknown } | undefined)?.what;
  if (!isClearable(what)) return res.status(400).json({ error: 'what must be "sessions" or "destinations"' });
  try {
    const freed = await clearTable(what);
    return res.json({ freed });
  } catch (e) {
    if (!isLockTimeout(e)) throw e;
    return res.status(503).json({ error: 'The table is busy. Nothing was deleted: try again in a minute.' });
  }
});

// POST /api/settings/users/:id/sign-out — end every session the account has,
// including displays signed in as it (#581).
router.post('/users/:id/sign-out', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ error: 'Invalid user id' });
  const user = await queryOne<{ username: string }>(`SELECT username FROM users WHERE id = $1`, [userId]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  await endAllSessions(userId);
  return res.json({ message: `Signed ${user.username} out everywhere, displays included.` });
});

// DELETE /api/settings/users/:id
router.delete('/users/:id', requireAdmin, async (req, res) => {
  if (parseInt(req.params.id) === req.user!.userId) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }
  const result = await query(`DELETE FROM users WHERE id = $1 RETURNING id`, [req.params.id]);
  if (!result.length) return res.status(404).json({ error: 'User not found' });
  // Its sessions stop working on their next request: the account is gone.
  forgetSessionAccount(parseInt(req.params.id, 10));
  return res.json({ message: 'User deleted' });
});

export default router;
