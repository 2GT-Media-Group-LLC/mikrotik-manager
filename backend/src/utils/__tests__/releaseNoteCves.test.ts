import { parseReleaseNoteCves, releasePlan, releaseNoteFixed, releaseNoteFixes, releaseName } from '../releaseNoteCves';

// download.mikrotik.com/routeros/<version>/CHANGELOG, as published.
const V64923 = "What's new in 6.49.23 (2026-10-07):\n\n*) system - improve stability (includes CVE-2026-84411);\n";
const V64922 = "What's new in 6.49.22 (2026-09-16):\n\n*) system - improve stability (includes CVE-2026-67281);\n";
const V7245 = "What's new in 7.24.5 (2026-09-29):\n\n*) bridge - disable DHCP snooping ip binding table (introduced in v7.24);\n*) system - improve stability;\n";

describe('parseReleaseNoteCves', () => {
  it('finds the CVE and keeps the line naming it', () => {
    expect(parseReleaseNoteCves(V64923)).toEqual([{ id: 'CVE-2026-84411', line: 'system - improve stability (includes CVE-2026-84411)' }]);
  });
  it('finds none in notes without one', () => {
    expect(parseReleaseNoteCves(V7245)).toEqual([]);
  });
  it('takes several per line, once each, case-insensitively', () => {
    const r = parseReleaseNoteCves('*) ssh - fix (cve-2026-1111, CVE-2026-22222);\n*) winbox - CVE-2026-1111 again;');
    expect(r.map((c) => c.id)).toEqual(['CVE-2026-1111', 'CVE-2026-22222']);
  });
});

describe('releasePlan', () => {
  it('reads the patch releases up to the latest in the same line', () => {
    expect(releasePlan('6.49.20', '6.49.23')).toEqual([
      { major: 6, minor: 49, fromPatch: 0, toPatch: 20 },
      { major: 6, minor: 49, fromPatch: 21, toPatch: 23 },
    ]);
  });
  it('walks intermediate minors to their end, and the latest minor to the latest', () => {
    expect(releasePlan('7.22.3', '7.24.5')).toEqual([
      { major: 7, minor: 22, fromPatch: 0, toPatch: 3 },
      { major: 7, minor: 22, fromPatch: 4, toPatch: null },
      { major: 7, minor: 23, fromPatch: 0, toPatch: null },
      { major: 7, minor: 24, fromPatch: 0, toPatch: 5 },
    ]);
  });
  it('starts a pre-release at its own final release', () => {
    expect(releasePlan('7.25rc2', '7.25.1')).toEqual([{ major: 7, minor: 25, fromPatch: 0, toPatch: 1 }]);
  });
  it('reads nothing when up to date, newer, or on another major', () => {
    expect(releasePlan('6.49.23', '6.49.23')).toEqual([]);
    expect(releasePlan('7.24.5', '7.24.4')).toEqual([]);
    expect(releasePlan('6.49.22', '7.24.5')).toEqual([]);
  });
  it('names a .0 release the way MikroTik does', () => {
    expect(releaseName(7, 25, 0)).toBe('7.25');
    expect(releaseName(6, 49, 23)).toBe('6.49.23');
  });
});

describe('releaseNoteFixes', () => {
  const notes = [
    { version: '6.49.22', cves: parseReleaseNoteCves(V64922) },
    { version: '6.49.23', cves: parseReleaseNoteCves(V64923) },
    { version: '7.24.6', cves: [{ id: 'CVE-2026-9999', line: 'ssh - fix (CVE-2026-9999)' }] },
    { version: '7.25', cves: [{ id: 'CVE-2026-9999', line: 'ssh - fix (CVE-2026-9999)' }] },
  ];

  it("counts a fix in a later release against Stanley's 6.49.22", () => {
    const r = releaseNoteFixes('6.49.22', notes);
    expect([...r.keys()]).toEqual(['CVE-2026-84411']);
    expect(r.get('CVE-2026-84411')).toEqual({ fixedIn: '6.49.23', line: 'system - improve stability (includes CVE-2026-84411)' });
  });

  it('counts both against an older release, and none against the newest', () => {
    expect([...releaseNoteFixes('6.49.21', notes).keys()].sort()).toEqual(['CVE-2026-67281', 'CVE-2026-84411']);
    expect(releaseNoteFixes('6.49.23', notes).size).toBe(0);
  });

  it('keeps v6 fixes off v7, and uses the earliest release that names a CVE', () => {
    expect(releaseNoteFixes('7.24.5', notes).get('CVE-2026-9999')?.fixedIn).toBe('7.24.6');
    expect(releaseNoteFixes('7.24.6', notes).size).toBe(0);
    expect(releaseNoteFixes('7.24.5', notes).has('CVE-2026-84411')).toBe(false);
  });
});

// The CVEs MikroTik's 7.24 and 7.25 notes name, as published by 2026-12-07.
describe('releaseNoteFixes, for a CVE fixed in two lines (#764)', () => {
  const note = (version: string, ...ids: string[]) => ({ version, cves: ids.map((id) => ({ id, line: `system - improve stability (includes ${ids.join(', ')})` })) });
  const line724 = [
    note('7.24.3', 'CVE-2026-67278', 'CVE-2026-16347'),
    note('7.24.5', 'CVE-2026-103903'),
    note('7.24.6', 'CVE-2026-98432'),
    note('7.24.7', 'CVE-2026-63887', 'CVE-2026-64320', 'CVE-2026-68431'),
    note('7.24.8', 'CVE-2026-99362', 'CVE-2026-99744', 'CVE-2026-139281'),
  ];
  const line725 = [
    note('7.25', 'CVE-2026-31431', 'CVE-2026-67280'),
    note('7.25.1', 'CVE-2026-98432'),
    note('7.25.2', 'CVE-2026-63887', 'CVE-2026-64320', 'CVE-2026-68431'),
    note('7.25.3', 'CVE-2026-99362', 'CVE-2026-99744', 'CVE-2026-139281'),
  ];
  const notes = [...line724, ...line725];
  const found = (v: string, n = notes) => [...releaseNoteFixes(v, n)].map(([id, f]) => `${id} ${f.fixedIn}`).sort();

  it('leaves out what the long-term release already fixed', () => {
    expect(found('7.24.8')).toEqual(['CVE-2026-31431 7.25', 'CVE-2026-67280 7.25']);
  });
  it("names the fix in the device's own line, not the other one", () => {
    expect(found('7.24.6')).toContain('CVE-2026-63887 7.24.7');
  });
  it('still counts a CVE against stable when only long-term had the fix by then', () => {
    expect(found('7.25.1')).toEqual([
      'CVE-2026-139281 7.25.3', 'CVE-2026-63887 7.25.2', 'CVE-2026-64320 7.25.2', 'CVE-2026-68431 7.25.2',
      'CVE-2026-99362 7.25.3', 'CVE-2026-99744 7.25.3',
    ]);
  });
  it('counts nothing against the newest stable, nor an older line\'s fix against a newer line', () => {
    expect(found('7.25.3')).toEqual([]);
    expect(found('7.25', line724)).toEqual([]);
  });
  it('counts a pre-release as before its own final release', () => {
    expect(found('7.25rc2')).toContain('CVE-2026-31431 7.25');
  });

  it('uses an own-line fix to clear a lingering NVD match despite a newer stable fix', () => {
    expect(releaseNoteFixed('7.24.8', notes).has('CVE-2026-63887')).toBe(true);
    expect(releaseNoteFixed('7.24.6', notes).has('CVE-2026-63887')).toBe(false);
    expect(releaseNoteFixed('7.25.3', notes).has('CVE-2026-63887')).toBe(true);
    expect(releaseNoteFixed('7.25.1', notes).has('CVE-2026-63887')).toBe(false);
  });
});
