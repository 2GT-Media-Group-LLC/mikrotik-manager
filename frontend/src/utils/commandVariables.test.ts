import { describe, expect, it } from 'vitest';
import {
  checkValue, commonInterfaces, defsFor, effectiveValue, formErrors, hasVariables, malformedVariable, variableNames, type VarDef,
} from './commandVariables';
import { variableEditorErrors } from '../components/templates/TemplateVariablesEditor';

const command = [
  '/interface vlan add name=vlan-pos vlan-id={{var:vlan_pos}} interface={{var:uplink}}',
  '/system identity set name="{{var:site_name}}-R2"',
  '/user set admin password="{{secret:admin_pw}}"',
].join('\n');
const defs: VarDef[] = [
  { name: 'vlan_pos', label: 'POS VLAN', type: 'vlan', default: '20' },
  { name: 'uplink', label: 'Uplink', type: 'interface', default: '' },
];

describe('command template variables in the form (#655)', () => {
  it('lists the variables with the template’s definitions, plain text otherwise', () => {
    expect(variableNames(command)).toEqual(['vlan_pos', 'uplink', 'site_name']);
    expect(defsFor(command, defs)).toEqual([...defs, { name: 'site_name', label: '', type: 'text', default: '' }]);
    expect(hasVariables('/system identity print')).toBe(false);
  });

  it('uses the default for an empty field', () => {
    expect(effectiveValue(defs[0], {})).toBe('20');
    expect(effectiveValue(defs[0], { vlan_pos: ' 30 ' })).toBe('30');
  });

  it('refuses values inline with the server’s reasons', () => {
    expect(formErrors(command, defs, {})).toEqual({ uplink: 'Needs a value.', site_name: 'Needs a value.' });
    const errs = formErrors(command, defs, { vlan_pos: '5000', uplink: 'ether1 disabled=yes', site_name: 'a"; /system reboot' });
    expect(errs.vlan_pos).toMatch(/VLAN ID/);
    expect(errs.uplink).toMatch(/spaces/);
    expect(errs.site_name).toMatch(/Can’t contain/);
    // Spaces are fine inside quotes.
    expect(formErrors(command, defs, { uplink: 'ether1', site_name: 'Main Office' })).toEqual({});
  });

  it('checks an interface against the selected devices’ interfaces', () => {
    expect(formErrors(command, defs, { uplink: 'sfp1', site_name: 'x' }, ['ether1', 'ether2'])).toEqual({
      uplink: 'Choose an interface the selected devices have.',
    });
    expect(commonInterfaces([['ether1', 'ether10', 'ether2'], [], ['ether2', 'ether1', 'ether10']])).toEqual(['ether1', 'ether2', 'ether10']);
    expect(commonInterfaces([[], []])).toBeNull();
    expect(commonInterfaces([['ether1'], ['sfp1']])).toEqual([]);
  });

  it('matches the server on types', () => {
    expect(checkValue('192.0.2.1', 'ip', false)).toBeNull();
    expect(checkValue('2001:db8::/64', 'cidr', false)).toBeNull();
    expect(checkValue('192.0.2.1', 'cidr', false)).toMatch(/prefix/);
    expect(checkValue('-3', 'integer', false)).toBeNull();
  });

  it('spots placeholders written wrong, and reserved names', () => {
    expect(malformedVariable('x={{var:two words}}')).toMatch(/isn’t written right/);
    expect(malformedVariable('x={{var:constructor}}')).toMatch(/can’t be used/);
    expect(formErrors('x={{var:constructor}}', [], {})).toEqual({});
  });

  it('checks a template’s defaults in the editor', () => {
    expect(variableEditorErrors(command, defs)).toEqual({});
    expect(variableEditorErrors(command, [{ ...defs[0], default: '0' }])).toEqual({ vlan_pos: expect.stringMatching(/^Default: Enter a VLAN ID/) });
    expect(variableEditorErrors('x={{VAR:a}}', [])).toEqual({ _: expect.stringMatching(/isn’t written right/) });
  });
});
