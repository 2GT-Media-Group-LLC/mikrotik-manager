/**
 * Everything encrypted with the manager's key, in one place (outside review
 * P2-29).
 *
 * The earlier sweep only re-encrypted device and preset passwords, so SSH
 * private keys, the OIDC client secret and encrypted backups stayed under the
 * old key forever, and the old key could never be retired. It also swallowed
 * every failure, so nothing said when data had become unreadable.
 *
 * This lists every encrypted value, reports which key opens each one, and
 * re-encrypts anything still under an older key.
 */
import { hasPlaintextSecret, sealConfig, sensitiveKeys } from '../utils/alertChannelSecrets';
import { SEALED_PREFIX, isSealed, seal, sealedCiphertext } from '../utils/sealed';
import * as fs from 'fs';
import { query } from '../config/database';
import { encrypt, decrypt, ciphertextKeyState } from '../utils/crypto';
import { AI_SETTINGS_KEY } from './mcp/settings';

export interface LocationStatus {
  location: string;
  current: number;
  old: number;
  unreadable: number;
}

/** Encrypted columns: table, row key, column, and a name for the UI. */
const COLUMNS: Array<{ table: string; id: string; column: string; label: string }> = [
  { table: 'devices', id: 'id', column: 'api_password_encrypted', label: 'Device API passwords' },
  { table: 'command_secrets', id: 'id', column: 'value_encrypted', label: 'Command secrets' },
  { table: 'platform_backup_destinations', id: 'id', column: 'secret_encrypted', label: 'Platform backup destination secrets' },
  { table: 'platform_backup_settings', id: 'id', column: 'passphrase_encrypted', label: 'Platform backup passphrase' },
  { table: 'device_ca', id: 'id', column: 'key_encrypted', label: 'Certificate authority key' },
  { table: 'devices', id: 'id', column: 'ssh_password_encrypted', label: 'Device SSH passwords' },
  { table: 'devices', id: 'id', column: 'api_password_pending_encrypted', label: 'Device passwords being changed' },
  { table: 'client_ip_sources', id: 'id', column: 'community_encrypted', label: 'Client IP source SNMP communities' },
  { table: 'client_ip_sources', id: 'id', column: 'v3_auth_key_encrypted', label: 'Client IP source SNMPv3 keys' },
  { table: 'client_ip_sources', id: 'id', column: 'v3_priv_key_encrypted', label: 'Client IP source SNMPv3 privacy keys' },
  { table: 'client_ip_sources', id: 'id', column: 'api_key_encrypted', label: 'Firewall API keys' },
  { table: 'client_ip_sources', id: 'id', column: 'api_secret_encrypted', label: 'Firewall API secrets and passwords' },
  { table: 'unifi_consoles', id: 'id', column: 'key_encrypted', label: 'UniFi console API keys' },
  { table: 'credential_presets', id: 'id', column: 'api_password_encrypted', label: 'Credential preset API passwords' },
  { table: 'credential_presets', id: 'id', column: 'ssh_password_encrypted', label: 'Credential preset SSH passwords' },
  { table: 'device_ssh_keys', id: 'device_id', column: 'private_key_encrypted', label: 'Device SSH private keys' },
  { table: 'romon_settings', id: 'id', column: 'secret_encrypted', label: 'RoMON secrets' },
  { table: 'jump_hosts', id: 'id', column: 'password_encrypted', label: 'Jump host passwords' },
  { table: 'jump_hosts', id: 'id', column: 'private_key_encrypted', label: 'Jump host private keys' },
  { table: 'jump_hosts', id: 'id', column: 'passphrase_encrypted', label: 'Jump host key passphrases' },
  { table: 'backup_binary_settings', id: 'id', column: 'password_encrypted', label: 'Binary backup password' },
  // Missed at first: a restore on a new server, or a key change,
  // left these under the old key.
  { table: 'devices', id: 'id', column: 'ssh_private_key_encrypted', label: 'Device SSH login keys' },
  { table: 'devices', id: 'id', column: 'ssh_key_passphrase_encrypted', label: 'Device SSH login key passphrases' },
  { table: 'credential_presets', id: 'id', column: 'ssh_private_key_encrypted', label: 'Credential preset SSH keys' },
  { table: 'credential_presets', id: 'id', column: 'ssh_key_passphrase_encrypted', label: 'Credential preset SSH key passphrases' },
  { table: 'firmware_mirrors', id: 'id', column: 'password_encrypted', label: 'Package mirror logins' },
  { table: 'site_wifi_networks', id: 'id', column: 'passphrase_encrypted', label: 'Site Wi-Fi passphrases' },
  { table: 'site_wifi_originals', id: 'id', column: 'settings_encrypted', label: 'Radio settings from before Site Wi-Fi' },
];

/** WireGuard private keys made for a tunnel end not set up yet: encrypted values inside JSON. */
async function wireguardPendingKeys(): Promise<Array<{ id: number; keys: Record<string, string> }>> {
  const rows = await query<{ id: number; pending_keys: Record<string, unknown> | null }>(
    `SELECT id, pending_keys FROM wireguard_tunnels WHERE pending_keys IS NOT NULL AND pending_keys <> '{}'::jsonb`).catch(() => []);
  return rows.map((r) => ({
    id: r.id,
    keys: Object.fromEntries(Object.entries(r.pending_keys ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1])),
  }));
}

/** Settings whose value is an object with one encrypted field. */
const SETTINGS: Array<{ key: string; field: string; label: string }> = [
  { key: 'oidc_config', field: 'client_secret_encrypted', label: 'SSO client secret' },
  { key: AI_SETTINGS_KEY, field: 'oauth_client_secret_encrypted', label: 'AI Connections client secret' },
];

/** Columns of sealed values (utils/sealed.ts), which may also hold plaintext from before they were sealed. */
const SEALED_COLUMNS: Array<{ table: string; column: string; label: string }> = [
  { table: 'webhooks', column: 'secret', label: 'Webhook signing secrets' },
  { table: 'dns_sources', column: 'password', label: 'DNS server passwords' },
];

type Row = { id: number; value: string };

async function columnRows(c: (typeof COLUMNS)[number]): Promise<Row[]> {
  // Identifiers come from the fixed list above, never from a request.
  return query<Row>(`SELECT ${c.id} AS id, ${c.column} AS value FROM ${c.table} WHERE ${c.column} IS NOT NULL AND ${c.column} <> ''`);
}

async function settingSecret(s: (typeof SETTINGS)[number]): Promise<{ config: Record<string, unknown>; value: string } | null> {
  const rows = await query<{ value: Record<string, unknown> }>(`SELECT value FROM app_settings WHERE key = $1`, [s.key]);
  const config = rows[0]?.value;
  const value = config?.[s.field];
  return typeof value === 'string' && value ? { config, value } : null;
}

/** Alert channels whose settings hold secrets (sealed or not), with their type. */
async function alertChannels(): Promise<Array<{ id: number; type: string; config: Record<string, unknown> }>> {
  return query<{ id: number; type: string; config: Record<string, unknown> }>(`SELECT id, type, config FROM alert_channels`);
}

/** Sealed secret fields of one channel's settings: [key, ciphertext]. */
function sealedFields(type: string, config: Record<string, unknown>): Array<[string, string]> {
  const keys = sensitiveKeys(type);
  const out: Array<[string, string]> = [];
  for (const [key, v] of Object.entries(config ?? {})) {
    const c = keys.has(key) && typeof v === 'string' ? sealedCiphertext(v) : null;
    if (c) out.push([key, c]);
  }
  return out;
}

async function webhookSecrets(): Promise<Array<{ id: number; secret: string }>> {
  return query<{ id: number; secret: string }>(`SELECT id, secret FROM webhooks WHERE secret IS NOT NULL AND secret <> ''`);
}

/** The sealed values of one column, as ciphertext; plaintext ones are left out. */
async function sealedRows(c: (typeof SEALED_COLUMNS)[number]): Promise<Row[]> {
  // Identifiers come from the fixed list above, never from a request.
  const rows = await query<Row>(`SELECT id, ${c.column} AS value FROM ${c.table} WHERE ${c.column} IS NOT NULL AND ${c.column} <> ''`);
  return rows.flatMap((r) => {
    const value = sealedCiphertext(r.value);
    return value ? [{ id: r.id, value }] : [];
  });
}

/**
 * Seal alert channel and webhook secrets stored in plaintext before 0.24.50
 * (outside review S7). Run at startup once the key is confirmed; values
 * already sealed are left alone, so it is a no-op after the first run.
 */
export async function sealPlaintextSecrets(): Promise<number> {
  let sealed = 0;
  for (const ch of await alertChannels()) {
    if (!ch.config || !hasPlaintextSecret(ch.type, ch.config)) continue;
    await query(`UPDATE alert_channels SET config = $1 WHERE id = $2`, [JSON.stringify(sealConfig(ch.type, ch.config)), ch.id]);
    sealed++;
  }
  for (const w of await webhookSecrets()) {
    if (isSealed(w.secret)) continue;
    await query(`UPDATE webhooks SET secret = $1 WHERE id = $2`, [seal(w.secret), w.id]);
    sealed++;
  }
  if (sealed > 0) console.log(`[secrets] encrypted ${sealed} alert channel / webhook secret(s) that were stored in plaintext`);
  return sealed;
}

async function encryptedBackups(): Promise<Array<{ id: number; file_path: string }>> {
  return query<{ id: number; file_path: string }>(`SELECT id, file_path FROM backups WHERE encrypted = TRUE`);
}

function tally(location: string, states: Array<'current' | 'old' | 'none'>): LocationStatus {
  return {
    location,
    current: states.filter((s) => s === 'current').length,
    old: states.filter((s) => s === 'old').length,
    unreadable: states.filter((s) => s === 'none').length,
  };
}

/**
 * Which key opens each stored value, by location. Backups are read from disk,
 * so `includeFiles` can be turned off where that would be slow (startup).
 */
export async function encryptionStatus(includeFiles = true): Promise<LocationStatus[]> {
  const out: LocationStatus[] = [];
  for (const c of COLUMNS) {
    const rows = await columnRows(c);
    out.push(tally(c.label, rows.map((r) => ciphertextKeyState(r.value))));
  }
  for (const st of SETTINGS) {
    const saved = await settingSecret(st);
    if (saved) out.push(tally(st.label, [ciphertextKeyState(saved.value)]));
  }
  const channelStates = (await alertChannels()).flatMap((ch) => sealedFields(ch.type, ch.config).map(([, c]) => ciphertextKeyState(c)));
  out.push(tally('Alert channel secrets', channelStates));
  for (const c of SEALED_COLUMNS) out.push(tally(c.label, (await sealedRows(c)).map((r) => ciphertextKeyState(r.value))));
  out.push(tally('WireGuard keys waiting for a tunnel end', (await wireguardPendingKeys()).flatMap((t) => Object.values(t.keys).map(ciphertextKeyState))));
  if (includeFiles) {
    const states: Array<'current' | 'old' | 'none'> = [];
    for (const b of await encryptedBackups()) {
      try {
        states.push(ciphertextKeyState(fs.readFileSync(b.file_path, 'utf8').trim()));
      } catch {
        states.push('none'); // missing or unreadable file
      }
    }
    out.push(tally('Encrypted backups', states));
  }
  return out.filter((l) => l.current + l.old + l.unreadable > 0);
}

export interface ReencryptResult {
  rewritten: number;
  unreadable: number;
}

/** Re-encrypt every value still under an older key. Values no key opens are counted, not touched. */
export async function reencryptAll(): Promise<ReencryptResult> {
  let rewritten = 0;
  let unreadable = 0;

  for (const c of COLUMNS) {
    for (const row of await columnRows(c)) {
      const state = ciphertextKeyState(row.value);
      if (state === 'none') { unreadable++; continue; }
      if (state === 'current') continue;
      await query(`UPDATE ${c.table} SET ${c.column} = $1 WHERE ${c.id} = $2`, [encrypt(decrypt(row.value)), row.id]);
      rewritten++;
    }
  }

  for (const st of SETTINGS) {
    const saved = await settingSecret(st);
    if (!saved) continue;
    const state = ciphertextKeyState(saved.value);
    if (state === 'none') { unreadable++; continue; }
    if (state === 'current') continue;
    const config = { ...saved.config, [st.field]: encrypt(decrypt(saved.value)) };
    await query(`UPDATE app_settings SET value = $1, updated_at = NOW() WHERE key = $2`, [config, st.key]);
    rewritten++;
  }

  for (const ch of await alertChannels()) {
    const replaced = new Map<string, string>();
    for (const [key, c] of sealedFields(ch.type, ch.config)) {
      const state = ciphertextKeyState(c);
      if (state === 'none') { unreadable++; continue; }
      if (state === 'current') continue;
      replaced.set(key, SEALED_PREFIX + encrypt(decrypt(c)));
      rewritten++;
    }
    if (replaced.size > 0) {
      const config = Object.fromEntries(Object.entries(ch.config).map(([k, v]) => [k, replaced.get(k) ?? v]));
      await query(`UPDATE alert_channels SET config = $1 WHERE id = $2`, [JSON.stringify(config), ch.id]);
    }
  }

  for (const c of SEALED_COLUMNS) {
    for (const row of await sealedRows(c)) {
      const state = ciphertextKeyState(row.value);
      if (state === 'none') { unreadable++; continue; }
      if (state === 'current') continue;
      await query(`UPDATE ${c.table} SET ${c.column} = $1 WHERE id = $2`, [SEALED_PREFIX + encrypt(decrypt(row.value)), row.id]);
      rewritten++;
    }
  }

  for (const t of await wireguardPendingKeys()) {
    const next: Record<string, string> = { ...t.keys };
    let changed = false;
    for (const [end, c] of Object.entries(t.keys)) {
      const state = ciphertextKeyState(c);
      if (state === 'none') { unreadable++; continue; }
      if (state === 'current') continue;
      next[end] = encrypt(decrypt(c));
      changed = true;
      rewritten++;
    }
    if (changed) await query(`UPDATE wireguard_tunnels SET pending_keys = $2::jsonb WHERE id = $1`, [t.id, JSON.stringify(next)]);
  }

  for (const b of await encryptedBackups()) {
    let content: string;
    try {
      content = fs.readFileSync(b.file_path, 'utf8').trim();
    } catch {
      unreadable++;
      continue;
    }
    const state = ciphertextKeyState(content);
    if (state === 'none') { unreadable++; continue; }
    if (state === 'current') continue;
    // Write beside the original and rename over it, so a crash never leaves a half-written backup.
    const tmp = `${b.file_path}.reencrypt`;
    fs.writeFileSync(tmp, encrypt(decrypt(content)), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, b.file_path);
    rewritten++;
  }

  if (rewritten > 0) console.log(`[secrets] re-encrypted ${rewritten} stored value(s) under the current key`);
  if (unreadable > 0) console.error(`[secrets] ${unreadable} stored value(s) can't be decrypted with any known key`);
  return { rewritten, unreadable };
}

/** Stored values no known key opens, from the database only (quick enough for startup). */
export async function countUnreadable(): Promise<number> {
  const status = await encryptionStatus(false);
  return status.reduce((n, l) => n + l.unreadable, 0);
}

/** Which table columns hold encrypted values (read-only), for comparing backups (#2 of 2026-10-18). */
export function encryptedColumns(): ReadonlyArray<{ table: string; column: string; label: string }> {
  return COLUMNS.map(({ table, column, label }) => ({ table, column, label }));
}
