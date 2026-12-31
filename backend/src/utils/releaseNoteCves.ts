import { parseRosVersion, compareRosVersions } from './rosVersion';

/**
 * CVEs named in MikroTik's own release notes (discussion #85).
 *
 * NVD takes days or weeks to analyse a new CVE, and until it does there are no
 * affected versions to match, so a device one release behind a security fix
 * looked clean. MikroTik's notes say it plainly ("system - improve stability
 * (includes CVE-2026-84411)"), so a CVE a release fixes counts against the
 * earlier versions of the same major release that don't have the fix.
 */

export interface NoteCve {
  id: string;
  /** The release-note line that names it, without the "*) " bullet. */
  line: string;
}

export interface ReleaseNote {
  version: string;
  cves: NoteCve[];
}

const CVE_ID = /CVE-\d{4}-\d{4,7}/gi;

/** The CVE ids a release's notes name, each with the first line that does. */
export function parseReleaseNoteCves(text: string): NoteCve[] {
  const seen = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const ids = raw.match(CVE_ID);
    if (!ids) continue;
    const line = raw.replace(/^\s*\*\)\s*/, '').replace(/[;\s]+$/, '').trim().slice(0, 300);
    for (const id of ids) {
      const key = id.toUpperCase();
      if (!seen.has(key)) seen.set(key, line);
    }
  }
  return [...seen.entries()].map(([id, line]) => ({ id, line }));
}

/** "7.25", not "7.25.0": how MikroTik names a .0 release. */
export function releaseName(major: number, minor: number, patch: number): string {
  return patch === 0 ? `${major}.${minor}` : `${major}.${minor}.${patch}`;
}

/**
 * Releases to read for a device on `current`, up to `latest`, as runs of patch
 * numbers. They include its own line up to the version it runs: MikroTik fixes
 * the same CVE in the long-term and the stable line, and only the long-term
 * notes say a long-term release already has the fix (#764).
 * `toPatch` null means "until one doesn't exist": patch releases are numbered
 * in order, so the first missing one ends that line. Final releases only.
 */
export interface ProbeRun { major: number; minor: number; fromPatch: number; toPatch: number | null }

const MAX_MINORS = 15;

export function releasePlan(current: string, latest: string): ProbeRun[] {
  const c = parseRosVersion(current);
  const l = parseRosVersion(latest);
  if (!c || !l || compareRosVersions(latest, current) <= 0) return [];
  const [cMaj, cMin = 0, cPatch = 0] = c.parts;
  const [lMaj, lMin = 0, lPatch = 0] = l.parts;
  if (cMaj !== lMaj) return [];
  // A pre-release (7.25rc2) leads to its final release, so its own line starts at .0.
  const fromCurrent = c.preRank === Number.MAX_SAFE_INTEGER ? cPatch + 1 : cPatch;
  // Its own run, with an end: a patch number missing below `current` mustn't stop the search above it.
  const runs: ProbeRun[] = fromCurrent > 0 ? [{ major: cMaj, minor: cMin, fromPatch: 0, toPatch: fromCurrent - 1 }] : [];
  if (cMin === lMin) return [...runs, { major: cMaj, minor: cMin, fromPatch: fromCurrent, toPatch: lPatch }];
  runs.push({ major: cMaj, minor: cMin, fromPatch: fromCurrent, toPatch: null });
  for (let m = Math.max(cMin + 1, lMin - MAX_MINORS); m < lMin; m++) {
    runs.push({ major: cMaj, minor: m, fromPatch: 0, toPatch: null });
  }
  runs.push({ major: cMaj, minor: lMin, fromPatch: 0, toPatch: lPatch });
  return runs;
}

/**
 * The CVEs `version` doesn't have the fix for, going by the release notes.
 *
 * MikroTik fixes one CVE in several lines, so version order alone is wrong both
 * ways: 7.24.8 has the fix that 7.25.2 brought, because 7.24.7 did too, and
 * 7.25.1 doesn't have it although it is newer than 7.24.7 (#764). A fix in the
 * device's own line therefore decides. Without one, a fix in a newer line
 * counts against it, and a fix only in older lines doesn't.
 */
export function releaseNoteFixes(version: string, notes: ReleaseNote[]): Map<string, { fixedIn: string; line: string }> {
  const out = new Map<string, { fixedIn: string; line: string }>();
  const own = parseRosVersion(version);
  if (!own) return out;
  const [major, minor = 0] = own.parts;
  /** Per CVE, the earliest fix in the device's own line and in the newer ones. */
  const inOwnLine = new Map<string, { fixedIn: string; line: string }>();
  const inNewerLine = new Map<string, { fixedIn: string; line: string }>();
  for (const n of notes) {
    const parts = parseRosVersion(n.version)?.parts;
    if (!parts || parts[0] !== major || (parts[1] ?? 0) < minor) continue;
    const earliest = (parts[1] ?? 0) === minor ? inOwnLine : inNewerLine;
    for (const c of n.cves) {
      const prev = earliest.get(c.id);
      if (!prev || compareRosVersions(n.version, prev.fixedIn) < 0) earliest.set(c.id, { fixedIn: n.version, line: c.line });
    }
  }
  for (const [id, fix] of inOwnLine) {
    if (compareRosVersions(version, fix.fixedIn) < 0) out.set(id, fix);
  }
  for (const [id, fix] of inNewerLine) {
    if (!inOwnLine.has(id)) out.set(id, fix);
  }
  return out;
}

/** CVEs the device's own release line says were fixed by `version`. */
export function releaseNoteFixed(version: string, notes: ReleaseNote[]): Set<string> {
  const own = parseRosVersion(version);
  if (!own) return new Set();
  const [major, minor = 0] = own.parts;
  const fixed = new Set<string>();
  for (const note of notes) {
    const parts = parseRosVersion(note.version)?.parts;
    if (!parts || parts[0] !== major || (parts[1] ?? 0) !== minor) continue;
    if (compareRosVersions(note.version, version) > 0) continue;
    for (const c of note.cves) fixed.add(c.id);
  }
  return fixed;
}
