import {
  packageFileName, parseNewest, parseSha256File, planFiles, versionsToPrune, supportsLocalUpdate,
  matchLocalUpdate, clampKeepVersions, isMirrorFolder, downloadUrl, newestCompleteFrom, packageRoom, type FleetDevice,
  isMirrorVersion, isPreRelease, canonicalMirrorVersion, takesPreReleases,
} from '../firmwareMirror';

describe('packageFileName (#193)', () => {
  it('builds RouterOS 7 names, x86 without an architecture', () => {
    expect(packageFileName('routeros', '7.24.5', 'arm')).toBe('routeros-7.24.5-arm.npk');
    expect(packageFileName('wifi-qcom', '7.24.5', 'arm64')).toBe('wifi-qcom-7.24.5-arm64.npk');
    expect(packageFileName('routeros', '7.24.5', 'x86_64')).toBe('routeros-7.24.5.npk');
    expect(packageFileName('routeros', '7.24.5', 'x86')).toBe('routeros-7.24.5.npk');
    expect(packageFileName('routeros', '7.24.5', 'MIPSBE')).toBe('routeros-7.24.5-mipsbe.npk');
  });
  it('refuses anything that is not a package, architecture or version', () => {
    expect(packageFileName('../etc', '7.24.5', 'arm')).toBeNull();
    expect(packageFileName('routeros', '7.24.5;rm', 'arm')).toBeNull();
    expect(packageFileName('routeros', '6.49.22', 'arm')).toBeNull();
    expect(packageFileName('routeros', '7.24.5', 'arm/../x')).toBeNull();
  });
  it('names testing releases too (Discussion #85)', () => {
    expect(packageFileName('routeros', '7.26rc1', 'arm64')).toBe('routeros-7.26rc1-arm64.npk');
    expect(packageFileName('routeros', '7.26beta3', 'x86_64')).toBe('routeros-7.26beta3.npk');
    expect(packageFileName('routeros', '7.26alpha1', 'arm')).toBeNull();
  });
  it('points at MikroTik', () => {
    expect(downloadUrl('7.24.5', 'routeros-7.24.5-arm.npk'))
      .toBe('https://download.mikrotik.com/routeros/7.24.5/routeros-7.24.5-arm.npk');
  });
});

describe('MikroTik answers', () => {
  it('reads the newest version', () => {
    expect(parseNewest('7.24.5 1790691687')).toBe('7.24.5');
    expect(parseNewest('7.25rc1 1790864328')).toBe('7.25rc1');
    expect(parseNewest('<html>')).toBeNull();
  });
  it('reads a .sha256 file', () => {
    expect(parseSha256File('62f02a07d8262ffe4e7dde57566a8c30b82a8ff05383e7bd8bc75c4c297c8d4e  routeros-7.24.5-arm.npk'))
      .toBe('62f02a07d8262ffe4e7dde57566a8c30b82a8ff05383e7bd8bc75c4c297c8d4e');
    expect(parseSha256File('not a hash')).toBeNull();
  });
});

describe('supportsLocalUpdate', () => {
  it('needs RouterOS 7.17 or later', () => {
    expect(supportsLocalUpdate('7.24.4')).toBe(true);
    expect(supportsLocalUpdate('7.17')).toBe(true);
    expect(supportsLocalUpdate('7.16.2')).toBe(false);
    expect(supportsLocalUpdate('6.49.22')).toBe(false);
    expect(supportsLocalUpdate(null)).toBe(false);
  });
});

describe('planFiles', () => {
  const d = (id: number, arch: string | null, pkgs: string[] | null, ver = '7.24.4'): FleetDevice =>
    ({ id, name: `d${id}`, architecture: arch, installed_packages: pkgs, ros_version: ver });

  it('needs every installed package for every architecture, once', () => {
    const plan = planFiles([
      d(1, 'arm', ['routeros', 'wifi-qcom']),
      d(2, 'arm', ['routeros', 'wifi-qcom']),
      d(3, 'arm64', ['routeros']),
      d(4, 'x86_64', ['routeros', 'container']),
    ], '7.24.5');
    expect(plan.files.map((f) => f.filename)).toEqual([
      'container-7.24.5.npk',
      'routeros-7.24.5-arm.npk',
      'routeros-7.24.5-arm64.npk',
      'routeros-7.24.5.npk',
      'wifi-qcom-7.24.5-arm.npk',
    ]);
    expect(plan.skipped).toEqual([]);
  });
  it('says which devices it cannot serve', () => {
    const plan = planFiles([d(1, 'arm', ['routeros'], '7.16.2'), d(2, null, null), d(3, 'mipsbe', ['routeros'], '6.49.22')], '7.24.5');
    expect(plan.files).toEqual([]);
    expect(plan.skipped.map((s) => s.id)).toEqual([1, 2, 3]);
    expect(plan.skipped[0].reason).toMatch(/older than 7\.17/);
  });
});

describe('versionsToPrune', () => {
  it('keeps the newest N', () => {
    expect(versionsToPrune(['7.23.7', '7.24.5', '7.24.4', '7.22.1'], 3)).toEqual(['7.22.1']);
    expect(versionsToPrune(['7.24.5', '7.24.4'], 1)).toEqual(['7.24.4']);
    expect(versionsToPrune(['7.24.5'], 3)).toEqual([]);
  });
  it('never keeps fewer than one or more than five', () => {
    expect(versionsToPrune(['7.24.5', '7.24.4'], 0)).toEqual(['7.24.4']);
    expect(clampKeepVersions(9)).toBe(5);
    expect(clampKeepVersions('x')).toBe(3);
    expect(clampKeepVersions(0)).toBe(1);
  });
});

describe('matchLocalUpdate', () => {
  const rows = [
    { '.id': '*1', name: 'wifi-qcom', version: '7.24.5', status: 'available' },
    { '.id': '*2', name: 'routeros', version: '7.24.5', status: 'available' },
    { '.id': '*3', name: 'routeros', version: '7.24.4', status: 'installed' },
  ];
  it('finds one entry per installed package at the target version', () => {
    expect(matchLocalUpdate(rows, ['routeros', 'wifi-qcom'], '7.24.5'))
      .toEqual({ ok: true, ids: [{ name: 'routeros', id: '*2' }, { name: 'wifi-qcom', id: '*1' }] });
  });
  it('refuses when any installed package is missing', () => {
    expect(matchLocalUpdate(rows, ['routeros', 'container'], '7.24.5')).toEqual({ ok: false, missing: ['container'] });
  });
});

describe('isMirrorFolder', () => {
  it('accepts a plain folder name only', () => {
    expect(isMirrorFolder('mtm-packages')).toBe(true);
    expect(isMirrorFolder('../x')).toBe(false);
    expect(isMirrorFolder('a/b')).toBe(false);
    expect(isMirrorFolder('')).toBe(false);
  });
});

describe('newestCompleteFrom', () => {
  const files = [
    { version: '7.24.5', filename: 'routeros-7.24.5-arm.npk' },
    { version: '7.24.4', filename: 'routeros-7.24.4-arm.npk' },
    { version: '7.24.4', filename: 'wifi-qcom-7.24.4-arm.npk' },
  ];
  it('picks the newest version with every package', () => {
    expect(newestCompleteFrom(files, 'arm', ['routeros'])).toBe('7.24.5');
    // 7.24.5 lacks wifi-qcom, so a device with it is offered 7.24.4 only.
    expect(newestCompleteFrom(files, 'arm', ['routeros', 'wifi-qcom'])).toBe('7.24.4');
  });
  it('offers nothing for an architecture or package it lacks', () => {
    expect(newestCompleteFrom(files, 'arm64', ['routeros'])).toBeNull();
    expect(newestCompleteFrom(files, 'arm', ['container'])).toBeNull();
    expect(newestCompleteFrom(files, null, ['routeros'])).toBeNull();
  });
});


// ── Disks (Discussion #85) ─────────────────────────────────────────────────

import { mirrorPath, mirrorDisks, suggestDisk, isDiskName } from '../firmwareMirror';

describe('mirror disks', () => {
  // A 64 MB RAM disk on a CRS309 (7.24.5), as /disk/print detail returns it.
  const tmpfs = { '.id': '*1', type: 'tmpfs', slot: 'mtmtest', fs: 'tmpfs', model: 'tmpfs', size: '64000000', free: '64000000',
    'mount-point': 'mtmtest', 'mount-filesystem': 'true', 'mount-read-only': 'false', interface: 'ram', mounted: 'true', disabled: 'false' };
  const sd = { '.id': '*2', type: 'hardware', slot: 'sd1', fs: 'ext4', model: 'SD card', size: '7948206080', free: '7700000000',
    'mount-point': 'sd1', 'mount-filesystem': 'true', 'mount-read-only': 'false', interface: 'sd', mounted: 'true', disabled: 'false' };
  const resource = { 'free-hdd-space': '2981888', 'total-hdd-space': '16777216' };

  it('puts the folder under the disk', () => {
    expect(mirrorPath('mtm-packages', null)).toBe('mtm-packages');
    expect(mirrorPath('mtm-packages', 'sd1')).toBe('sd1/mtm-packages');
  });

  it('lists internal storage first, then usable disks, marking RAM disks', () => {
    const disks = mirrorDisks([tmpfs, sd], resource);
    expect(disks.map((d) => [d.mount_point, d.free_bytes, d.ram])).toEqual([
      [null, 2981888, false], ['mtmtest', 64000000, true], ['sd1', 7700000000, false],
    ]);
    expect(disks[1].label).toBe('mtmtest (RAM disk)');
    expect(disks[2].label).toBe('sd1 (SD card, sd)');
  });

  it('leaves out read-only, unmounted, disabled and oddly named disks', () => {
    const bad = [
      { ...sd, 'mount-read-only': 'true' }, { ...sd, mounted: 'false' }, { ...sd, disabled: 'true' },
      { ...sd, 'mount-point': '' }, { ...sd, 'mount-point': '../etc' },
    ];
    expect(mirrorDisks(bad, resource)).toHaveLength(1);
  });

  it('suggests the most free space, never a RAM disk', () => {
    expect(suggestDisk(mirrorDisks([tmpfs, sd], resource))).toBe('sd1');
    expect(suggestDisk(mirrorDisks([tmpfs], resource))).toBeNull(); // internal, not the bigger RAM disk
  });

  it('accepts only plain disk names', () => {
    expect(isDiskName('sd1')).toBe(true);
    expect(isDiskName('usb1-part1')).toBe(true);
    expect(isDiskName('sd1/x')).toBe(false);
    expect(isDiskName('')).toBe(false);
  });
});

describe('packageRoom (Discussion #85)', () => {
  const MB = 1048576;

  it('checks storage on an ordinary device', () => {
    expect(packageRoom({ needBytes: 20 * MB, freeHdd: 90 * MB, freeMemory: 30 * MB, totalMemory: 256 * MB, ramRoot: false }))
      .toMatchObject({ ok: true, where: 'storage' });
    expect(packageRoom({ needBytes: 20 * MB, freeHdd: 10 * MB, freeMemory: 300 * MB, totalMemory: 512 * MB, ramRoot: false }))
      .toMatchObject({ ok: false, where: 'storage' });
  });

  it('checks memory on a 16 MB-flash device, whose downloads go to RAM (TEST, a CRS309)', () => {
    const r = packageRoom({ needBytes: 13 * MB, freeHdd: 2.8 * MB, freeMemory: 438 * MB, totalMemory: 512 * MB, ramRoot: true });
    expect(r).toMatchObject({ ok: true, where: 'memory' });
  });

  it("lets a 128 MB device upgrade with 42 MB free (Manuel's cAP ac)", () => {
    const r = packageRoom({ needBytes: 13 * MB, freeHdd: 2 * MB, freeMemory: 42 * MB, totalMemory: 128 * MB, ramRoot: true });
    expect(r).toMatchObject({ ok: true, where: 'memory' });
    expect(Math.round((r.needBytes - 13 * MB) / MB)).toBe(19);
    expect(packageRoom({ needBytes: 13 * MB, freeHdd: 2 * MB, freeMemory: 30 * MB, totalMemory: 128 * MB, ramRoot: true }).ok).toBe(false);
  });

  it('keeps a margin of memory for the device to run on', () => {
    // hAP lite class: 32 MB of RAM can't take a 12 MB package and still run.
    expect(packageRoom({ needBytes: 12 * MB, freeHdd: 1 * MB, freeMemory: 14 * MB, totalMemory: 32 * MB, ramRoot: true }))
      .toMatchObject({ ok: false, where: 'memory' });
  });

  it('treats an unreported free figure as unknown rather than full', () => {
    expect(packageRoom({ needBytes: 12 * MB, freeHdd: 0, freeMemory: 0, totalMemory: 0, ramRoot: false }).ok).toBe(true);
  });
});

import { withMirrorUpdate } from '../firmwareMirror';

describe('withMirrorUpdate (#482)', () => {
  const none = { available: false, latest: null };

  it('a newer version on the mirror is an update, even when the device found nothing itself', () => {
    expect(withMirrorUpdate('7.21.4', none, '7.22')).toEqual({ available: true, latest: '7.22' });
  });

  it('nothing newer on the mirror leaves the device\'s own answer alone', () => {
    expect(withMirrorUpdate('7.22', none, '7.22')).toEqual(none);
    expect(withMirrorUpdate('7.22', none, '7.21.4')).toEqual(none);
    expect(withMirrorUpdate('7.21', { available: true, latest: '7.22' }, null)).toEqual({ available: true, latest: '7.22' });
  });

  it('shows the newer of the two versions', () => {
    expect(withMirrorUpdate('7.20', { available: true, latest: '7.22' }, '7.21.4')).toEqual({ available: true, latest: '7.22' });
    expect(withMirrorUpdate('7.20', { available: true, latest: '7.21' }, '7.21.4')).toEqual({ available: true, latest: '7.21.4' });
  });

  it('an installed version it can\'t read is not offered the mirror\'s', () => {
    expect(withMirrorUpdate(null, none, '7.22')).toEqual(none);
    expect(withMirrorUpdate('', none, '7.22')).toEqual(none);
  });
});

describe('testing releases on the mirror (Discussion #85)', () => {
  it('knows a testing release from a final one', () => {
    expect(isMirrorVersion('7.26beta3')).toBe(true);
    expect(isMirrorVersion('7.26rc1')).toBe(true);
    expect(isMirrorVersion('7.26rc')).toBe(false);
    expect(isMirrorVersion('7.26-rc1')).toBe(false);
    expect(isPreRelease('7.26rc1')).toBe(true);
    expect(isPreRelease('7.25.3')).toBe(false);
  });
  it('rebuilds a version from its parts', () => {
    expect(canonicalMirrorVersion('7.026rc01')).toBe('7.26rc1');
    expect(canonicalMirrorVersion('7.24.05')).toBe('7.24.5');
    expect(canonicalMirrorVersion('7.24/../x')).toBeNull();
  });
  it('offers a testing release only to a device on testing or development', () => {
    const files = [
      { version: '7.25.3', filename: 'routeros-7.25.3-arm64.npk' },
      { version: '7.26rc1', filename: 'routeros-7.26rc1-arm64.npk' },
    ];
    expect(newestCompleteFrom(files, 'arm64', ['routeros'])).toBe('7.25.3');
    expect(newestCompleteFrom(files, 'arm64', ['routeros'], true)).toBe('7.26rc1');
    expect(takesPreReleases('testing')).toBe(true);
    expect(takesPreReleases('development')).toBe(true);
    expect(takesPreReleases('stable')).toBe(false);
    expect(takesPreReleases(null)).toBe(false);
  });
});
