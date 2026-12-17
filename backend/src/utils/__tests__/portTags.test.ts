import { tagName, tagColor, nextTagColor, portTagChange, vlanId, bridgeName, TAG_PALETTE } from '../portTags';

describe('port tags', () => {
  it('takes plain names and #rrggbb colors', () => {
    expect(tagName('  guest isolated ')).toBe('guest isolated');
    expect(tagName('cams_2.west-1')).toBe('cams_2.west-1');
    expect(tagName('')).toHaveProperty('error');
    expect(tagName('-dash')).toHaveProperty('error');
    expect(tagName('a'.repeat(41))).toHaveProperty('error');
    expect(tagName('bad;name')).toHaveProperty('error');
    expect(tagColor('#F59E0B')).toBe('#f59e0b');
    expect(tagColor('red')).toHaveProperty('error');
    expect(tagColor('#fff')).toHaveProperty('error');
  });

  it('offers the next unused palette color', () => {
    expect(nextTagColor([])).toBe(TAG_PALETTE[0]);
    expect(nextTagColor([TAG_PALETTE[0].toUpperCase()])).toBe(TAG_PALETTE[1]);
    expect(nextTagColor(TAG_PALETTE)).toBe(TAG_PALETTE[0]);
  });

  it('reads a change to the chosen ports', () => {
    expect(portTagChange({ ports: ['ether2', 'ether2', 'sfp1'], add: [3], remove: ['4'] }))
      .toEqual({ ports: ['ether2', 'sfp1'], add: [3], remove: [4] });
    expect(portTagChange({ ports: [], add: [1] })).toHaveProperty('error');
    expect(portTagChange({ ports: ['ether 2'], add: [1] })).toHaveProperty('error');
    expect(portTagChange({ ports: ['ether2'], add: [0] })).toHaveProperty('error');
    expect(portTagChange({ ports: ['ether2'], add: [1], remove: [1] })).toHaveProperty('error');
    expect(portTagChange({ ports: ['ether2'] })).toHaveProperty('error');
  });

  it('takes a VLAN ID from 1 to 4094', () => {
    expect(vlanId('20')).toBe(20);
    expect(vlanId(4094)).toBe(4094);
    for (const bad of ['0', '4095', '2.5', 'x', '', undefined]) expect(vlanId(bad)).toHaveProperty('error');
  });

  it('takes a bridge name exactly as the router has it', () => {
    expect(bridgeName('bridge')).toBe('bridge');
    expect(bridgeName(' br-lan ')).toBe(' br-lan ');
    expect(bridgeName('a'.repeat(64))).toBe('a'.repeat(64));
    for (const bad of ['', 'a'.repeat(65), 'br\nx', 'br\u0000', 7, undefined]) expect(bridgeName(bad)).toHaveProperty('error');
  });
});
