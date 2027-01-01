/**
 * The arithmetic of the local firmware mirror (#193), kept pure so it can be
 * tested without a router, a download or a database.
 *
 * The manager keeps a designated RouterOS device (the package server) stocked
 * with the packages the fleet runs; other devices pull them through
 * /system/package/local-update, which RouterOS has from 7.17.
 */
import { compareRosVersions, isNewerRosVersion, parseRosVersion } from './rosVersion';

/** local-update, the client side of the mirror, first shipped in 7.17. */
export const LOCAL_UPDATE_MIN_VERSION = '7.17';

export const DEFAULT_MIRROR_FOLDER = 'mtm-packages';

/**
 * The package server login's group, and its permissions. Shown on hardware:
 * listing needs more than read and winbox (a group with only read, ftp and
 * winbox listed nothing), and downloading needs ftp. This is RouterOS's
 * built-in read group plus ftp, the set proven to list and download. Narrowing
 * it is a follow-up; until then a dedicated package server is the advice,
 * since ftp lets the login read every file on the router.
 */
export const MIRROR_GROUP = 'mtm-mirror';
export const MIRROR_GROUP_POLICY = 'local,telnet,ssh,reboot,read,test,winbox,password,web,sniff,sensitive,api,romon,rest-api,ftp';
export const MIN_KEEP_VERSIONS = 1;
export const MAX_KEEP_VERSIONS = 5;
export const DEFAULT_KEEP_VERSIONS = 3;

const PACKAGE_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;
const ARCH_RE = /^[a-z0-9_]{2,16}$/;
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;

const MIRROR_VERSION_RE = /^7\.(\d{1,3})(?:\.(\d{1,3}))?(?:(beta|rc)(\d{1,3}))?$/;

/** A RouterOS 7 release: 7.x or 7.x.y, or a testing one, 7.xbetaN or 7.xrcN (Discussion #85). */
export function isMirrorVersion(v: string): boolean {
  return MIRROR_VERSION_RE.test(String(v ?? ''));
}

/** A testing release, 7.26beta3 or 7.26rc1, which only devices on testing or development take. */
export function isPreRelease(v: string): boolean {
  return !!MIRROR_VERSION_RE.exec(String(v ?? ''))?.[3];
}

/** "7.24.5" or "7.26rc1" rebuilt from its parts, so only those survive. Null when it isn't one. */
export function canonicalMirrorVersion(v: string): string | null {
  const m = MIRROR_VERSION_RE.exec(String(v ?? ''));
  if (!m) return null;
  return `7.${Number(m[1])}${m[2] !== undefined ? `.${Number(m[2])}` : ''}${m[3] ? `${m[3]}${Number(m[4])}` : ''}`;
}

/** Whether a device takes testing releases: its update channel is testing or development. */
export function takesPreReleases(channel: string | null | undefined): boolean {
  return channel === 'testing' || channel === 'development';
}

export function isMirrorFolder(f: string): boolean {
  return FOLDER_RE.test(f);
}

/** Whether a device's RouterOS can pull from a package server. */
export function supportsLocalUpdate(rosVersion: string | null | undefined): boolean {
  const parsed = parseRosVersion(rosVersion);
  if (!parsed || parsed.parts[0] !== 7) return false;
  return compareRosVersions(rosVersion, LOCAL_UPDATE_MIN_VERSION) >= 0;
}

/**
 * RouterOS 7 package file name: `<package>-<version>-<arch>.npk`, except x86,
 * whose files carry no architecture (`routeros-7.24.5.npk`). Devices report
 * x86 as `x86_64`. Returns null for anything that doesn't look like a real
 * package, architecture or version, so a name is never built from junk.
 */
export function packageFileName(pkg: string, version: string, arch: string): string | null {
  const a = arch.toLowerCase();
  if (!PACKAGE_RE.test(pkg) || !ARCH_RE.test(a) || !isMirrorVersion(version)) return null;
  if (a === 'x86' || a === 'x86_64') return `${pkg}-${version}.npk`;
  return `${pkg}-${version}-${a}.npk`;
}

export function downloadUrl(version: string, filename: string): string {
  return `https://download.mikrotik.com/routeros/${version}/${filename}`;
}

/** MikroTik's "newest" answer: "7.24.5 1790691687" → "7.24.5". */
export function parseNewest(body: string): string | null {
  const v = (body || '').trim().split(/\s+/)[0] || '';
  return isMirrorVersion(v) ? v : null;
}

/** The first field of a `.sha256` file, if it is a SHA-256. */
export function parseSha256File(body: string): string | null {
  const h = (body || '').trim().split(/\s+/)[0]?.toLowerCase() || '';
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
}

export interface FleetDevice {
  id: number;
  name: string;
  architecture: string | null;
  installed_packages: string[] | null;
  ros_version: string | null;
}

export interface NeededFile {
  package: string;
  architecture: string;
  filename: string;
}

export interface FleetPlan {
  files: NeededFile[];
  /** Devices the mirror can't serve yet, with the reason. */
  skipped: { id: number; name: string; reason: string }[];
}

/**
 * The files a version needs for these devices: every installed package for
 * every architecture in use, once each. Uploading routeros alone would leave
 * a device's other packages at the old version, and RouterOS disables a
 * mismatched wifi-qcom on reboot, so an access point would come back with no
 * wireless.
 */
export function planFiles(devices: FleetDevice[], version: string): FleetPlan {
  const files = new Map<string, NeededFile>();
  const skipped: FleetPlan['skipped'] = [];
  for (const d of devices) {
    if (!supportsLocalUpdate(d.ros_version)) {
      skipped.push({ id: d.id, name: d.name, reason: `RouterOS ${d.ros_version || 'unknown'} is older than ${LOCAL_UPDATE_MIN_VERSION}` });
      continue;
    }
    if (!d.architecture || !d.installed_packages?.length) {
      skipped.push({ id: d.id, name: d.name, reason: 'Its architecture and packages haven’t been read yet' });
      continue;
    }
    const arch = d.architecture.toLowerCase();
    for (const pkg of d.installed_packages) {
      const filename = packageFileName(pkg, version, arch);
      if (!filename) continue;
      files.set(filename, { package: pkg, architecture: arch, filename });
    }
  }
  return {
    files: [...files.values()].sort((a, b) => a.filename.localeCompare(b.filename)),
    skipped,
  };
}

/** Versions to drop so only the newest `keep` remain. */
export function versionsToPrune(versions: string[], keep: number): string[] {
  const k = clampKeepVersions(keep);
  const sorted = [...new Set(versions)].sort((a, b) => compareRosVersions(b, a));
  return sorted.slice(k);
}

export function clampKeepVersions(n: unknown): number {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v)) return DEFAULT_KEEP_VERSIONS;
  return Math.min(MAX_KEEP_VERSIONS, Math.max(MIN_KEEP_VERSIONS, v));
}

export interface LocalUpdateRow {
  '.id'?: string;
  name?: string;
  version?: string;
  status?: string;
}

/**
 * What a device would pull for a target version: one local-update entry per
 * installed package. A package with no entry at that version means the
 * mirror can't upgrade this device safely, so nothing is downloaded.
 */
export function matchLocalUpdate(
  rows: LocalUpdateRow[],
  installed: string[],
  version: string,
): { ok: true; ids: { name: string; id: string }[] } | { ok: false; missing: string[] } {
  const ids: { name: string; id: string }[] = [];
  const missing: string[] = [];
  for (const pkg of installed) {
    const row = rows.find((r) => r.name === pkg && r.version === version && r['.id']);
    if (row) ids.push({ name: pkg, id: row['.id']! });
    else missing.push(pkg);
  }
  return missing.length ? { ok: false, missing } : { ok: true, ids };
}

/**
 * The newest version among a mirror's files that has every installed package
 * of a device, for its architecture. Null when none is complete. A testing
 * release only counts for a device that takes them, so a mirror on the
 * testing channel never offers a stable device a beta.
 */
export function newestCompleteFrom(
  files: { version: string; filename: string }[],
  arch: string | null,
  packages: string[] | null,
  /** Testing releases count too: the device is on testing or development. */
  preReleases = false,
): string | null {
  if (!arch || !packages?.length) return null;
  const byVersion = new Map<string, Set<string>>();
  for (const f of files) {
    if (!preReleases && isPreRelease(f.version)) continue;
    if (!byVersion.has(f.version)) byVersion.set(f.version, new Set());
    byVersion.get(f.version)!.add(f.filename);
  }
  const a = arch.toLowerCase();
  const complete = [...byVersion.entries()]
    .filter(([v, names]) => packages.every((p) => { const n = packageFileName(p, v, a); return !!n && names.has(n); }))
    .map(([v]) => v)
    .sort((x, y) => compareRosVersions(y, x));
  return complete[0] ?? null;
}


/**
 * Fold what a device's mirror holds into its "update available" flag (#482).
 * A device that gets its packages from a mirror often has no internet, so its
 * own check against MikroTik finds nothing; the mirror holding a newer version
 * is an update all the same. The newer of the two versions is the one shown.
 * Only ever adds an update: with nothing newer on the mirror, the device's own
 * answer stands.
 */
export function withMirrorUpdate(
  installed: string | null | undefined,
  own: { available: boolean; latest: string | null },
  mirrorVersion: string | null | undefined,
): { available: boolean; latest: string | null } {
  if (!mirrorVersion || !isNewerRosVersion(mirrorVersion, installed)) return own;
  const latest = own.latest && isNewerRosVersion(own.latest, mirrorVersion) ? own.latest : mirrorVersion;
  return { available: true, latest };
}

// ─── Where the packages go (Discussion #85) ─────────────────────────────────
//
// Many devices have 16 MB of flash, too little for more than one version, and
// some carry a microSD card or USB stick. A mirror can keep its packages on any
// mounted, writable disk instead of internal storage. RouterOS shows a disk in
// the file tree under its mount point (sd1/, usb1/), so the folder becomes
// `<mount-point>/<folder>`.

const DISK_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

export function isDiskName(d: string): boolean {
  return DISK_RE.test(d);
}

/** Where the packages live on the server: `mtm-packages` or `sd1/mtm-packages`. */
export function mirrorPath(folder: string, disk: string | null | undefined): string {
  return disk ? `${disk}/${folder}` : folder;
}

export interface MirrorDisk {
  /** Mount point (the top-level name in the file tree); null for internal storage. */
  mount_point: string | null;
  label: string;
  free_bytes: number;
  size_bytes: number;
  /** A RAM disk (tmpfs): emptied on every reboot. */
  ram: boolean;
}

const bytes = (v: string | undefined): number => {
  const n = Number(String(v ?? '').replace(/\s/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/**
 * Disks a mirror can use, from `/disk/print detail`: mounted, writable, with a
 * mount point that is a plain name. Internal storage comes first, from
 * `/system/resource` (free-hdd-space).
 */
export function mirrorDisks(disks: Record<string, string>[], resource: Record<string, string> | undefined): MirrorDisk[] {
  const out: MirrorDisk[] = [{
    mount_point: null,
    label: 'Internal storage',
    free_bytes: bytes(resource?.['free-hdd-space']),
    size_bytes: bytes(resource?.['total-hdd-space']),
    ram: false,
  }];
  for (const d of disks) {
    const mp = (d['mount-point'] || '').trim();
    const mounted = d['mount-filesystem'] !== 'false' && d['mount-filesystem'] !== 'no'
      && d['mounted'] !== 'false' && d['disabled'] !== 'true';
    const readOnly = d['mount-read-only'] === 'true' || d['mount-read-only'] === 'yes';
    if (!mp || !mounted || readOnly || !isDiskName(mp)) continue;
    const ram = d['type'] === 'tmpfs' || d['fs'] === 'tmpfs';
    const kind = ram ? 'RAM disk' : [d['model'], d['interface']].filter((x) => x && x !== 'tmpfs').join(', ') || d['type'] || 'disk';
    out.push({ mount_point: mp, label: `${mp} (${kind})`, free_bytes: bytes(d['free']), size_bytes: bytes(d['size']), ram });
  }
  return out;
}

/** The suggested disk: the most free space, never a RAM disk. */
export function suggestDisk(disks: MirrorDisk[]): string | null {
  const best = disks.filter((d) => !d.ram).sort((a, b) => b.free_bytes - a.free_bytes)[0];
  return best?.mount_point ?? null;
}

/**
 * Whether a device has room to download a set of packages from the mirror.
 *
 * Most devices keep downloads on their storage, so it's free-hdd-space. A
 * device with 16 MB of flash (CRS309, hAP ac², many older boards) runs its
 * root filesystem in RAM and has the flash mounted as `flash`: packages
 * downloaded to the top level go to RAM and are installed from there on
 * reboot. Measuring those against the flash's free space refused every
 * upgrade (a CRS309 has about 3 MB free on flash and 450 MB of RAM), so for
 * them it's free memory, keeping a margin for the device itself to run on:
 * 15% of its memory, and never under 16 MB. A floor of 32 MB refused a cAP ac
 * (128 MB, 42 MB of it free) a 13 MB upgrade.
 */
export function packageRoom(opts: {
  needBytes: number;
  freeHdd: number;
  freeMemory: number;
  totalMemory: number;
  /** True when the device has a top-level `flash` disk, so its root is in RAM. */
  ramRoot: boolean;
}): { ok: boolean; where: 'storage' | 'memory'; freeBytes: number; needBytes: number } {
  if (!opts.ramRoot) {
    // free-hdd-space 0 or missing reads as unknown, not as full.
    return { ok: !opts.freeHdd || opts.needBytes <= opts.freeHdd, where: 'storage', freeBytes: opts.freeHdd, needBytes: opts.needBytes };
  }
  const reserve = Math.max(16 * 1048576, Math.round(opts.totalMemory * 0.15));
  const needBytes = opts.needBytes + reserve;
  return { ok: !opts.freeMemory || needBytes <= opts.freeMemory, where: 'memory', freeBytes: opts.freeMemory, needBytes };
}
