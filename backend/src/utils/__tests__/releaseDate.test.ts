import { isReleaseVersion, releaseDateOf } from '../releaseDate';
import { laterChange, rosChange, type LastRosChange } from '../rosChange';

describe('release dates from MikroTik changelogs (#755)', () => {
  it('reads the first line', () => {
    expect(releaseDateOf('7.16.1', "What's new in 7.16.1 (2024-Oct-10 17:03):\n\n*) bgp - fixed 2023-Jan-01")).toBe('2024-10-10');
    expect(releaseDateOf('7.20beta2', "What's new in 7.20beta2 (2025-May-27 13:33):")).toBe('2025-05-27');
    expect(releaseDateOf('6.49.10', "\r\nWhat's new in 6.49.10 (2023-Sep-15 08:06):\r\n")).toBe('2023-09-15');
  });

  it('gives nothing for another version, no date, or a page that is no changelog', () => {
    expect(releaseDateOf('7.16', "What's new in 7.16.1 (2024-Oct-10 17:03):")).toBeNull();
    expect(releaseDateOf('7.16.1', "What's new in 7.16.1:")).toBeNull();
    expect(releaseDateOf('7.16.1', "What's new in 7.16.1 (2024-Foo-10 17:03):")).toBeNull();
    expect(releaseDateOf('7.16.1', '<html>')).toBeNull();
    expect(releaseDateOf('7.16.1', '')).toBeNull();
  });

  it('takes only versions, as they go into a URL', () => {
    for (const v of ['7.16', '7.16.1', '6.49.10', '7.20rc3', '7.20beta2']) expect(isReleaseVersion(v)).toBe(true);
    for (const v of ['', '7', '7.16/../x', '7.16.1 (stable)', '7.16?x', '../7.16']) expect(isReleaseVersion(v)).toBe(false);
  });
});

describe('what a change of version was (#755)', () => {
  const r = (version: string | null, serial: string | null = 'AAA') => ({ version, serial });
  it('tells an upgrade from a downgrade', () => {
    expect(rosChange(r('7.20'), r('7.20.1'))).toBe('upgrade');
    expect(rosChange(r('7.21beta3'), r('7.21'))).toBe('upgrade');
    expect(rosChange(r('7.21'), r('7.20.8'))).toBe('downgrade');
  });
  it('sees none in a first reading, the same version, a failed one, or another router', () => {
    expect(rosChange(r(null), r('7.20'))).toBeNull();
    expect(rosChange(r(''), r('7.20'))).toBeNull();
    expect(rosChange(r('7.20'), r('7.20 (stable)'))).toBeNull();
    expect(rosChange(r('7.20'), r(''))).toBeNull();
    expect(rosChange(r('7.20', 'AAA'), r('7.21', 'BBB'))).toBeNull();
    // A CHR has no serial number.
    expect(rosChange(r('7.20', null), r('7.21', null))).toBe('upgrade');
  });
  it('uses the later of a poll and a rollout', () => {
    const c = (at: string, source: 'rollout' | 'outside') => ({ at, source }) as LastRosChange;
    const a = c('2026-12-01T10:00:00Z', 'outside'), b = c('2026-12-02T10:00:00Z', 'rollout');
    expect(laterChange(a, b)).toBe(b);
    expect(laterChange(c('2026-12-03T10:00:00Z', 'outside'), b)?.source).toBe('outside');
    expect(laterChange(undefined, b)).toBe(b);
    expect(laterChange(a, undefined)).toBe(a);
    expect(laterChange(undefined, undefined)).toBeNull();
  });
});
