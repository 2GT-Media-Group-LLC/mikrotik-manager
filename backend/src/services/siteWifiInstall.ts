/**
 * This MikroTik Manager's own mark in Site Wi-Fi tags (utils/siteWifi): 8 hex
 * characters, made once and kept in app_settings. Two managers that share an
 * access point tell their SSIDs apart by it. A platform restore brings it
 * back with the rest, so the restored install still knows its SSIDs.
 */
import { randomBytes } from 'crypto';
import { query, queryOne } from '../config/database';

export const SITE_WIFI_INSTALL_KEY = 'site_wifi_install';
const VALID = /^[0-9a-f]{8}$/;

let cached: string | null = null;

export async function siteWifiInstall(): Promise<string> {
  if (cached) return cached;
  const read = async () => {
    const row = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [SITE_WIFI_INSTALL_KEY]);
    return typeof row?.value === 'string' && VALID.test(row.value) ? row.value : null;
  };
  let id = await read();
  if (!id) {
    // Two requests at once both try; the first to insert wins and both read it back.
    await query(
      `INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
      [SITE_WIFI_INSTALL_KEY, JSON.stringify(randomBytes(4).toString('hex'))]);
    id = await read();
  }
  if (!id) throw new Error('Could not record this install\'s Site Wi-Fi mark');
  cached = id;
  return id;
}

/** Tests only. */
export function resetSiteWifiInstallCache(): void { cached = null; }
