import { filterSections, sectionOf, sectionsIn, wrapForSkip, extractSkips, supportsOnError, restoreOptions } from '../rscRestore';

const EXPORT = [
  '# 2026-12-04 10:00:00 by RouterOS 7.25.2',
  '# model = RB1100x4',
  '/interface bridge',
  'add name=bridge1',
  '/disk',
  'add parent=sata1 partition-number=1 partition-offset=512 partition-size=\\',
  '    64017353728 type=partition',
  '/interface list',
  'add name=WAN',
  '/ip address',
  'add address=10.0.0.1/24 interface=bridge1',
  '/system routerboard settings',
  'set auto-upgrade=yes',
  '/system identity',
  'set name=edge',
].join('\n');

describe('sections (#560)', () => {
  it('files disks and RouterBOOT under hardware', () => {
    expect(sectionOf('/disk')).toBe('hardware');
    expect(sectionOf('/system routerboard settings')).toBe('hardware');
    expect(sectionOf('/system identity')).toBe('other');
    expect([...sectionsIn(EXPORT)].sort()).toEqual(['addresses', 'hardware', 'interfaces', 'other']);
  });

  it('keeps only the chosen sections, header and order intact', () => {
    const out = filterSections(EXPORT, ['interfaces', 'addresses', 'other']);
    expect(out).toContain('# model = RB1100x4');
    expect(out).not.toContain('/disk');
    expect(out).not.toContain('partition-size');
    expect(out).not.toContain('routerboard');
    expect(out.indexOf('/interface bridge')).toBeLessThan(out.indexOf('/ip address'));
    expect(out).toContain('set name=edge');
  });
});

describe('skip what exists (#561)', () => {
  it('wraps each command, a multi-line one whole, and leaves paths and comments', () => {
    const { script, commands } = wrapForSkip(EXPORT, true);
    const lines = script.split('\n');
    expect(lines[0]).toBe('# 2026-12-04 10:00:00 by RouterOS 7.25.2');
    expect(lines[2]).toBe('/interface bridge');
    // An add looks for an identical entry first, so a menu with no unique name gets no second copy.
    expect(lines[3]).toBe(':onerror mtmErr in={ :local mtmN 0; :do { :set mtmN [:len [find name=bridge1]] } on-error={}; '
      + ':if ($mtmN > 0) do={ :put "mtm-skip 4 already there with the same settings" } else={ add name=bridge1 } } '
      + 'do={ :put ("mtm-skip 4 " . $mtmErr) }');
    // The /disk add spans two lines: wrapped as one command, its continuation kept, its search on one line.
    expect(lines[5]).toBe(':onerror mtmErr in={ :local mtmN 0; :do { :set mtmN [:len [find parent=sata1 partition-number=1 partition-offset=512 partition-size=64017353728 type=partition]] } on-error={}; '
      + ':if ($mtmN > 0) do={ :put "mtm-skip 6 already there with the same settings" } else={ add parent=sata1 partition-number=1 partition-offset=512 partition-size=\\');
    expect(lines[6]).toBe('    64017353728 type=partition } } do={ :put ("mtm-skip 6 " . $mtmErr) }');
    // A set is wrapped as it is.
    expect(lines.at(-1)).toBe(':onerror mtmErr in={ set name=edge } do={ :put ("mtm-skip 15 " . $mtmErr) }');
    expect(commands.get(6)).toBe('add parent=sata1 partition-number=1 partition-offset=512 partition-size= 64017353728 type=partition');
    expect(commands.size).toBe(6);
  });

  it('on RouterOS before 7.13, :do on-error without the reason', () => {
    const { script } = wrapForSkip('/system identity\nset name=x', false);
    expect(script).toBe('/system identity\n:do { set name=x } on-error={ :put "mtm-skip 2" }');
    expect(supportsOnError('7.13')).toBe(true);
    expect(supportsOnError('7.25.2 (stable)')).toBe(true);
    expect(supportsOnError('7.12.1')).toBe(false);
    expect(supportsOnError('6.49.19')).toBe(false);
    expect(supportsOnError(null)).toBe(false);
  });

  it('takes the skip reports out of the output, as a real RouterOS 7.25 printed them', () => {
    const { commands } = wrapForSkip('/interface list\nadd name=WAN\n/disk\nadd parent=sata1', true);
    const output = [
      'mtm-skip 2 failure: already have interface list with such name (/interface/list/add; line 2)',
      'mtm-skip 4 input does not match any value of parent (/disk/add (parent); line 4)',
      'Script file loaded and executed successfully',
    ].join('\r\n');
    const { rest, skipped } = extractSkips(output, commands);
    expect(rest.trim()).toBe('Script file loaded and executed successfully');
    expect(skipped).toEqual([
      { line: 2, command: 'add name=WAN', error: 'failure: already have interface list with such name' },
      { line: 4, command: 'add parent=sata1', error: 'input does not match any value of parent' },
    ]);
  });

  it('a v6 report has no reason, except an identical entry found', () => {
    const { commands } = wrapForSkip('/interface list\nadd name=WAN\nadd name=LAN', false);
    expect(extractSkips('mtm-skip 2\nmtm-skip 3 already there with the same settings\nScript file loaded and executed successfully', commands).skipped)
      .toEqual([{ line: 2, command: 'add name=WAN', error: null }, { line: 3, command: 'add name=LAN', error: 'already there with the same settings' }]);
  });
});

describe('restoreOptions', () => {
  it('accepts sections and skip_existing, refuses anything else', () => {
    expect(restoreOptions(undefined)).toEqual({});
    expect(restoreOptions({ sections: ['interfaces', 'firewall', 'firewall'], skip_existing: true }))
      .toEqual({ sections: ['interfaces', 'firewall'], skipExisting: true });
    expect(restoreOptions({ sections: [] })).toHaveProperty('error');
    expect(restoreOptions({ sections: ['disks'] })).toHaveProperty('error');
    expect(restoreOptions({ skip_existing: 'yes' })).toHaveProperty('error');
  });
});
