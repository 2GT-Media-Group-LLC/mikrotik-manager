import { neighbourPort, needsHostTable, learnedKey, type PortContext } from '../neighbourPort';

const ctx: PortContext = {
  vlanParent: new Map([
    ['VLAN10_Server', 'ether5'], // a routed VLAN on a port
    ['VLAN20', 'bridge1'], // a VLAN on the bridge
    ['VLAN30', 'bond1'],
    ['inner', 'outer'], ['outer', 'sfp1'], // QinQ
    ['loop-a', 'loop-b'], ['loop-b', 'loop-a'],
  ]),
  bridges: new Set(['bridge1']),
  learnedOn: new Map([[learnedKey('bridge1', '02:00:00:00:00:0a'), 'ether3']]),
};

describe('the port a neighbour was heard on (#676)', () => {
  it('follows a VLAN to the port or bond it sits on', () => {
    expect(neighbourPort('VLAN10_Server', null, ctx)).toEqual({ port: 'ether5', via: 'VLAN10_Server' });
    expect(neighbourPort('VLAN30', null, ctx)).toEqual({ port: 'bond1', via: 'VLAN30' });
    expect(neighbourPort('inner', null, ctx)).toEqual({ port: 'sfp1', via: 'inner' });
  });

  it('on a bridge, takes the port the bridge learned the MAC on', () => {
    expect(neighbourPort('VLAN20', '02:00:00:00:00:0A', ctx)).toEqual({ port: 'ether3', via: 'VLAN20' });
    expect(neighbourPort('bridge1', '02:00:00:00:00:0a', ctx)).toEqual({ port: 'ether3', via: 'bridge1' });
  });

  it('keeps the nearest known interface when the port can\'t be told', () => {
    expect(neighbourPort('VLAN20', '02:00:00:00:00:0b', ctx)).toEqual({ port: 'bridge1', via: 'VLAN20' });
    expect(neighbourPort('VLAN20', null, ctx)).toEqual({ port: 'bridge1', via: 'VLAN20' });
  });

  it('leaves a physical port alone, and stops on a loop', () => {
    expect(neighbourPort('ether2', '02:00:00:00:00:0a', ctx)).toEqual({ port: 'ether2', via: null });
    expect(neighbourPort('loop-a', null, ctx).port).toMatch(/^loop-/);
  });

  it('reads the host table only when a bridge is involved', () => {
    expect(needsHostTable(['ether2', 'VLAN10_Server'], ctx)).toBe(false);
    expect(needsHostTable(['ether2', 'VLAN20'], ctx)).toBe(true);
  });
});
