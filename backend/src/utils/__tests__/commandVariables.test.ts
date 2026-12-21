import { isIP } from 'net';
import {
  variableNames, malformedVariable, hasVariables, quotedEverywhere, checkValue, parseVariableDefs, fillVariables,
  storedDefs, isIPv4, isIPv6, type VarDef,
} from '../commandVariables';

const template = [
  '/interface vlan add name=vlan-pos vlan-id={{var:vlan_pos}} interface=bridge',
  '/ip address add address={{var:pos_gateway}} interface=vlan-pos',
  '/ip pool add name=pool-pos ranges={{ var:pos_pool }}',
  '/system identity set name="{{var:site_name}}-R2"',
  '/user set admin password="{{secret:admin_pw}}"',
].join('\n');

const defs: VarDef[] = [
  { name: 'vlan_pos', label: 'POS VLAN', type: 'vlan', default: '20' },
  { name: 'pos_gateway', label: '', type: 'cidr', default: '' },
  { name: 'site_name', label: 'Site name', type: 'text', default: '' },
];

describe('command template variables (#655)', () => {
  it('finds the names a command uses, once each, in order', () => {
    expect(variableNames(template)).toEqual(['vlan_pos', 'pos_gateway', 'pos_pool', 'site_name']);
    expect(variableNames('/system identity print')).toEqual([]);
    expect(variableNames('{{var:a}} {{var:a}} {{secret:a}}')).toEqual(['a']);
  });

  it('spots placeholders that aren’t written right', () => {
    expect(malformedVariable(template)).toBeNull();
    expect(malformedVariable('name={{var:two words}}')).toMatch(/isn’t written right/);
    expect(malformedVariable('name={{VAR:x}}')).toMatch(/isn’t written right/);
    expect(malformedVariable('name={{ var : x }}')).toMatch(/isn’t written right/);
    expect(hasVariables('name={{ var : x }}')).toBe(true);
    expect(hasVariables('/system identity print')).toBe(false);
    expect(hasVariables('{{secret:x}}')).toBe(false);
  });

  it('knows which variables sit inside quotes', () => {
    const q = quotedEverywhere(template);
    expect(q.get('site_name')).toBe(true);
    expect(q.get('vlan_pos')).toBe(false);
    expect(q.get('pos_pool')).toBe(false);
    // Used both ways: the stricter rules apply.
    expect(quotedEverywhere('a="{{var:x}}" b={{var:x}}').get('x')).toBe(false);
    // An escaped quote doesn't end the string.
    expect(quotedEverywhere('a="say \\"hi\\" {{var:x}}"').get('x')).toBe(true);
    // A quote doesn't carry over to the next line.
    expect(quotedEverywhere('a="open\nb={{var:x}}').get('x')).toBe(false);
  });

  it('refuses what could end a string or start another command, anywhere', () => {
    for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a;b', 'a"b', 'a\\b', '$x', 'a$[/system reboot]', '[/system reboot]', '{{secret:pw}}', 'a\u2028b', 'a\u0085b']) {
      expect(checkValue(bad, 'text', true)).toMatch(/^Can’t contain/);
    }
    expect(checkValue('Main Office (2nd floor) #3', 'text', true)).toBeNull();
    expect(checkValue("Joe's Café", 'text', true)).toBeNull();
  });

  it('refuses spaces, # and brackets outside quotes, which would add to the command', () => {
    expect(checkValue('10 disabled=yes', 'text', false)).toMatch(/spaces/);
    expect(checkValue('a#b', 'text', false)).toMatch(/#/);
    expect(checkValue('(1+1)', 'text', false)).toMatch(/brackets/);
    expect(checkValue('192.0.2.10-192.0.2.99', 'text', false)).toBeNull();
  });

  it('checks typed values', () => {
    expect(checkValue('', 'text', true)).toBe('Needs a value.');
    expect(checkValue('x'.repeat(256), 'text', true)).toMatch(/Up to 255/);
    expect(checkValue('192.0.2.1', 'ip', false)).toBeNull();
    expect(checkValue('2001:db8::1', 'ip', false)).toBeNull();
    expect(checkValue('192.0.2.256', 'ip', false)).toMatch(/IP address/);
    expect(checkValue('192.0.2.0/24', 'ip', false)).toMatch(/IP address/);
    expect(checkValue('192.0.2.1/24', 'cidr', false)).toBeNull();
    expect(checkValue('2001:db8::/64', 'cidr', false)).toBeNull();
    expect(checkValue('192.0.2.0/33', 'cidr', false)).toMatch(/prefix/);
    expect(checkValue('2001:db8::/129', 'cidr', false)).toMatch(/prefix/);
    expect(checkValue('192.0.2.0', 'cidr', false)).toMatch(/prefix/);
    expect(checkValue('1', 'vlan', false)).toBeNull();
    expect(checkValue('4094', 'vlan', false)).toBeNull();
    for (const bad of ['0', '4095', '-1', '1.5', '0x10', '10a']) expect(checkValue(bad, 'vlan', false)).toMatch(/VLAN ID/);
    expect(checkValue('-42', 'integer', false)).toBeNull();
    expect(checkValue('4.2', 'integer', false)).toMatch(/whole number/);
    expect(checkValue('ether1', 'interface', false)).toBeNull();
  });

  it('reads IP addresses the way Node does', () => {
    const cases = ['192.0.2.1', '0.0.0.0', '255.255.255.255', '01.2.3.4', '1.2.3', '1.2.3.4.5', '::', '::1', '2001:db8::1',
      '2001:db8:0:0:0:0:0:1', '2001:db8::0:0:0:0:0:1', '::ffff:192.0.2.1', '1::2::3', ':1::2', '1:::2', 'fe80::1%eth0',
      '2001:db8:0:0:0:0:0:0:1', '12345::1', 'g::1', '1.2.3.4::', '::1.2.3.4', '1:2:3:4:5:6:1.2.3.4', '1:2:3:4:5:6:7:1.2.3.4'];
    for (const c of cases) {
      expect([c, isIPv4(c)]).toEqual([c, isIP(c) === 4]);
      expect([c, isIPv6(c)]).toEqual([c, isIP(c) === 6 && !c.includes('%')]);
    }
  });

  it('keeps one definition per variable used, in order, and checks defaults', () => {
    const r = parseVariableDefs([...defs, { name: 'unused', type: 'ip' }], template);
    expect(r).toEqual({
      defs: [
        defs[0], defs[1],
        { name: 'pos_pool', label: '', type: 'text', default: '' },
        defs[2],
      ],
    });
    expect(parseVariableDefs(undefined, template)).toMatchObject({ defs: expect.any(Array) });
    expect(parseVariableDefs([{ name: 'vlan_pos', type: 'vlan', default: '5000' }], template)).toEqual({ error: expect.stringMatching(/Default for vlan_pos: Enter a VLAN ID/) });
    expect(parseVariableDefs([{ name: 'pos_pool', default: 'a b' }], template)).toEqual({ error: expect.stringMatching(/spaces/) });
    expect(parseVariableDefs([{ name: 'site_name', default: 'Main Office' }], template)).toMatchObject({ defs: expect.any(Array) });
    expect(parseVariableDefs([{ name: 'x', type: 'colour' }], template)).toEqual({ error: expect.stringMatching(/type must be/) });
    expect(parseVariableDefs([{ name: 'bad name' }], template)).toEqual({ error: expect.stringMatching(/variable name/) });
    expect(parseVariableDefs([{ name: 'a' }, { name: 'a' }], template)).toEqual({ error: expect.stringMatching(/twice/) });
    expect(parseVariableDefs([{ name: 'a', label: 'x\ny' }], template)).toEqual({ error: expect.stringMatching(/label/) });
    expect(parseVariableDefs({}, template)).toEqual({ error: expect.stringMatching(/list/) });
    expect(parseVariableDefs([], 'x={{var:bad name}}')).toEqual({ error: expect.stringMatching(/isn’t written right/) });
  });

  it('fills a command in, with defaults, leaving secrets for later', () => {
    const r = fillVariables(template, defs, { pos_gateway: ' 192.0.2.1/24 ', pos_pool: '192.0.2.10-192.0.2.99', site_name: 'Main Office' });
    expect(r).toEqual({
      text: [
        '/interface vlan add name=vlan-pos vlan-id=20 interface=bridge',
        '/ip address add address=192.0.2.1/24 interface=vlan-pos',
        '/ip pool add name=pool-pos ranges=192.0.2.10-192.0.2.99',
        '/system identity set name="Main Office-R2"',
        '/user set admin password="{{secret:admin_pw}}"',
      ].join('\n'),
      values: { vlan_pos: '20', pos_gateway: '192.0.2.1/24', pos_pool: '192.0.2.10-192.0.2.99', site_name: 'Main Office' },
    });
  });

  it('refuses a variable with no value and no default, rather than leaving it in', () => {
    const r = fillVariables(template, defs, { pos_gateway: '192.0.2.1/24', site_name: 'x' });
    expect(r).toEqual({ errors: { pos_pool: 'Needs a value.' } });
    expect(fillVariables(template, defs, { pos_gateway: '192.0.2.1/24', pos_pool: 'p', site_name: 'x', vlan_pos: '9999' }))
      .toEqual({ errors: { vlan_pos: expect.stringMatching(/VLAN ID/) } });
    expect(fillVariables(template, defs, { pos_gateway: 1 })).toMatchObject({ errors: { pos_gateway: 'Must be text.' } });
    expect(fillVariables(template, defs, 'nonsense')).toMatchObject({ errors: { pos_gateway: 'Needs a value.' } });
    expect(fillVariables('x={{var:a b}}', [], {})).toEqual({ errors: { _: expect.stringMatching(/isn’t written right/) } });
  });

  it('refuses names an object already has, which would read the wrong thing', () => {
    for (const n of ['__proto__', 'constructor', 'toString']) {
      const cmd = `x={{var:${n}}}`;
      expect(variableNames(cmd)).toEqual([]);
      expect(malformedVariable(cmd)).toMatch(/can’t be used as a variable name/);
      expect(fillVariables(cmd, [], { [n]: 'v' })).toEqual({ errors: { _: expect.stringMatching(/can’t be used/) } });
      expect(parseVariableDefs([{ name: n }], 'y={{var:a}}')).toEqual({ error: expect.stringMatching(/variable name/) });
    }
  });

  it('leaves a command without variables as it is', () => {
    expect(fillVariables('/system identity print', [], undefined)).toEqual({ text: '/system identity print', values: {} });
  });

  it('reads stored definitions defensively', () => {
    expect(storedDefs(null)).toEqual([]);
    expect(storedDefs([{ name: 'a', type: 'vlan' }, { name: 'bad name', type: 'text' }, { name: 'c', type: 'nope' }, 'x']))
      .toEqual([{ name: 'a', label: '', type: 'vlan', default: '' }]);
  });
});
