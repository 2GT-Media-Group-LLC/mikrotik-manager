/**
 * When MikroTik released a RouterOS version (#755), from the first line of its
 * changelog. Kept for good once known: a changelog never changes.
 */
import { query } from '../config/database';
import { isReleaseVersion, releaseDateOf } from '../utils/releaseDate';

export const CHANGELOG_URL = (version: string) => `https://download.mikrotik.com/routeros/${version}/CHANGELOG`;

/** Is reading changelogs allowed? Local-Only Mode turns it off. */
export async function changelogAllowed(): Promise<boolean> {
  const row = await query<{ value: unknown }>(
    `SELECT value FROM app_settings WHERE key = 'firmware_changelog_enabled'`
  ).catch(() => []);
  return row[0]?.value !== false;
}

/** Keep the date from a changelog that was read; `text` null: there is none. Never fails its caller. */
export async function saveReleaseDate(version: string, text: string | null): Promise<void> {
  await query(
    `INSERT INTO ros_release_dates (version, released, checked_at) VALUES ($1, $2, NOW())
     ON CONFLICT (version) DO UPDATE SET released = COALESCE(EXCLUDED.released, ros_release_dates.released), checked_at = NOW()`,
    [version, text === null ? null : releaseDateOf(version, text)]
  ).catch((e) => console.warn(`[releaseDates] could not keep a release date: ${(e as Error).message}`));
}

/** Versions read at a time, and how long one that couldn't be read is left alone. */
const MAX_READS = 5;
const RETRY_MS = 60 * 60_000;
const nextTry = new Map<string, number>();
let reading: Promise<void> | null = null;

async function readMissing(versions: string[]): Promise<void> {
  for (const v of versions.slice(0, MAX_READS)) {
    nextTry.set(v, Date.now() + RETRY_MS);
    try {
      const res = await fetch(CHANGELOG_URL(v), { signal: AbortSignal.timeout(10_000) });
      if (res.ok) await saveReleaseDate(v, await res.text());
      else if (res.status === 404) await saveReleaseDate(v, null);
    } catch {
      return; // MikroTik can't be reached: the rest wouldn't be either.
    }
  }
}

/**
 * The release dates known for these versions, as YYYY-MM-DD. Missing ones are
 * read in the background, so nobody waits for MikroTik: they're there the next
 * time. In Local-Only Mode nothing is read and nothing is given.
 */
export async function releaseDates(wanted: (string | null | undefined)[]): Promise<Record<string, string>> {
  const versions = [...new Set(wanted.filter((v): v is string => !!v && isReleaseVersion(v)))];
  if (!versions.length || !(await changelogAllowed())) return {};
  const rows = await query<{ version: string; released: string | null; stale: boolean }>(
    `SELECT version, to_char(released, 'YYYY-MM-DD') AS released, checked_at < NOW() - INTERVAL '20 hours' AS stale
       FROM ros_release_dates WHERE version = ANY($1::text[])`, [versions]
  ).catch(() => null);
  if (!rows) return {};
  const settled = new Set(rows.filter((r) => r.released || !r.stale).map((r) => r.version));
  const missing = versions.filter((v) => !settled.has(v) && (nextTry.get(v) ?? 0) < Date.now());
  if (missing.length && !reading) reading = readMissing(missing).finally(() => { reading = null; });
  return Object.fromEntries(rows.filter((r) => r.released).map((r) => [r.version, r.released!]));
}

/** For tests: the read in progress. */
export const releaseDatesRead = (): Promise<void> => reading ?? Promise.resolve();
