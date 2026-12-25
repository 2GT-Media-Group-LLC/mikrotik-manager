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
    const { script, commands } = wrapForSkip(EXPORT, true, '');
    const lines = script.split('\n');
    expect(lines[0]).toBe('# 2026-12-04 10:00:00 by RouterOS 7.25.2');
    expect(lines[2]).toBe('/interface bridge');
    expect(lines[3]).toBe(':onerror mtmErr in={ add name=bridge1 } do={ :put ("mtm-skip 4 " . $mtmErr) }');
    // The /disk add spans two lines: wrapped as one command, its continuation kept.
    expect(lines[5]).toBe(':onerror mtmErr in={ add parent=sata1 partition-number=1 partition-offset=512 partition-size=\\');
    expect(lines[6]).toBe('    64017353728 type=partition } do={ :put ("mtm-skip 6 " . $mtmErr) }');
    expect(lines.at(-1)).toBe(':onerror mtmErr in={ set name=edge } do={ :put ("mtm-skip 15 " . $mtmErr) }');
    expect(commands.get(6)).toBe('add parent=sata1 partition-number=1 partition-offset=512 partition-size= 64017353728 type=partition');
    expect(commands.size).toBe(6);
  });

  /** The lines of `backup` whose add is left out on a device that exports `current`. */
  const leftOut = (backup: string, current: string) =>
    [...wrapForSkip(backup, true, current).script.matchAll(/^:put "mtm-skip (\d+) already there with the same settings"$/gm)].map((m) => Number(m[1]));

  it('leaves out an add the device has, whatever the property order or line breaks', () => {
    const backup = '/ip firewall nat\nadd action=masquerade chain=srcnat comment="to the \\"net\\"" out-interface=ether1\nadd action=accept chain=srcnat';
    const current = '/ip firewall nat\nadd chain=srcnat action=masquerade out-interface=ether1 comment="to \\\n    the \\"net\\""';
    expect(leftOut(backup, current)).toEqual([2]);
    // The same line in another menu is another thing.
    expect(leftOut(backup, current.replace('nat', 'mangle'))).toEqual([]);
  });

  it('adds back a rule when the device only has a narrower, a disabled or a differing one', () => {
    const drop = '/ip firewall filter\nadd action=drop chain=input';
    expect(leftOut(drop, `${drop} connection-state=invalid`)).toEqual([]);
    expect(leftOut(drop, `${drop} disabled=yes`)).toEqual([]);
    expect(leftOut('/ip route\nadd dst-address=0.0.0.0/0 gateway=10.0.0.1', '/ip route\nadd distance=200 dst-address=0.0.0.0/0 gateway=10.0.0.1')).toEqual([]);
    expect(leftOut(drop, drop)).toEqual([2]);
  });

  it('knows a route written with its defaults, and no other menu\'s', () => {
    const short = 'add dst-address=10.60.0.0/16 gateway=10.0.2.2';
    const long = 'add distance=1 dst-address=10.60.0.0/16 gateway=\\\n    10.0.2.2 routing-table=main scope=30 target-scope=10';
    expect(leftOut(`/ip route\n${short}`, `/ip route\n${long}`)).toEqual([2]);
    expect(leftOut(`/ipv6 route\n${long}`, `/ipv6 route\n${short}`)).toEqual([2]);
    expect(leftOut(`/ip route\n${short}`, `/ip route\n${long.replace('main', 'wan2')}`)).toEqual([]);
    expect(leftOut(`/ip firewall filter\n${short}`, `/ip firewall filter\n${long}`)).toEqual([]);
  });

  it('keeps as many copies as the backup has', () => {
    const rule = 'add action=passthrough chain=forward';
    expect(leftOut(`/ip firewall mangle\n${rule}\n${rule}`, `/ip firewall mangle\n${rule}`)).toEqual([2]);
  });

  it('keeps the backup\'s line numbers after a long add that is left out', () => {
    const { script } = wrapForSkip(EXPORT, true, '/disk\nadd parent=sata1 partition-number=1 partition-offset=512 partition-size=64017353728 type=partition');
    const lines = script.split('\n');
    expect(lines.slice(5, 8)).toEqual([':put "mtm-skip 6 already there with the same settings"', '', '/interface list']);
    expect(lines).toHaveLength(EXPORT.split('\n').length);
  });

  it('lists no value that could be a secret when the reader may not see the backup', () => {
    const backup = [
      '/ppp secret', 'add name=labvpn password=LabFake1 service=l2tp',
      '/snmp community', 'set [ find default=yes ] name=LabFake2',
      '/interface wireguard', 'add listen-port=51820 name=wg1 private-key="LabFake3= x"',
      '/system script', 'add name="a \\" password=LabFake4" source=":put \\"LabFake5 name=LabFake6\\""',
      '/ip ipsec identity', 'add peer=p1 secret=\\', '    LabFake7 name=x',
      '/ip service', 'set LabFake8 disabled=yes',
      '/interface list', 'add name=WAN',
    ].join('\n');
    const { commands, script } = wrapForSkip(backup, true, '', true);
    expect([...commands.values()]).toEqual([
      '/ppp secret add name=labvpn (other values hidden)',
      '/snmp community set (other values hidden)',
      '/interface wireguard add name=wg1 (other values hidden)',
      '/system script add name="a \\" password=LabFake4" (other values hidden)',
      '/ip ipsec identity add name=x (other values hidden)',
      '/ip service set disabled=yes (other values hidden)',
      '/interface list add name=WAN',
    ]);
    // What runs on the device is still whole.
    expect(script).toContain('password=LabFake1');
  });

  it('on RouterOS before 7.13, :do on-error without the reason', () => {
    const { script } = wrapForSkip('/system identity\nset name=x', false, '');
    expect(script).toBe('/system identity\n:do { set name=x } on-error={ :put "mtm-skip 2" }');
    expect(supportsOnError('7.13')).toBe(true);
    expect(supportsOnError('7.25.2 (stable)')).toBe(true);
    expect(supportsOnError('7.12.1')).toBe(false);
    expect(supportsOnError('6.49.19')).toBe(false);
    expect(supportsOnError(null)).toBe(false);
  });

  it('takes the skip reports out of the output, as a real RouterOS 7.25 printed them', () => {
    const { commands } = wrapForSkip('/interface list\nadd name=WAN\n/disk\nadd parent=sata1', true, '');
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
    const { commands } = wrapForSkip('/interface list\nadd name=WAN\nadd name=LAN', false, '');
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
