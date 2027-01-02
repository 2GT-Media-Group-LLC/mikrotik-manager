import { describe, it, expect } from 'vitest';
import { filterInterfaces, firstInterface, interfaceDetail, isPppoeSession, sessionCount, splitSessions } from './interfacePicker';

const list = [
  { name: '<pppoe-alice>', type: 'pppoe-in' },
  { name: 'ether1', type: 'ether', comment: 'Uplink' },
  { name: 'pppoe-out1', type: 'pppoe-out', addresses: ['203.0.113.9/32'] },
  { name: 'vlan20', type: 'vlan', addresses: ['192.0.2.1/25', '198.51.100.1/24'] },
  { name: 'ether2', type: 'ether', bridge_port: true, disabled: true },
  { name: '<l2tp-bob>', type: 'l2tp-in' },
];

describe('interface picker (#748)', () => {
  it('takes only dynamic PPPoE sessions for sessions, not the router\'s own PPPoE client', () => {
    expect(list.filter((i) => isPppoeSession(i.name)).map((i) => i.name)).toEqual(['<pppoe-alice>']);
    const { listed, sessions } = splitSessions(list);
    expect([listed.length, sessions.length]).toEqual([5, 1]);
    expect(firstInterface(list)).toBe('ether1');
    expect(firstInterface([list[0]])).toBe('');
  });

  it('finds an interface by name, type, comment or address, names first', () => {
    const names = (text: string) => filterInterfaces(list, text).map((i) => i.name);
    expect(names('')).toHaveLength(6);
    expect(names('uplink')).toEqual(['ether1']);
    expect(names('198.51')).toEqual(['vlan20']);
    expect(names('ETHER 2')).toEqual(['ether2']);
    expect(names('pppoe')).toEqual(['pppoe-out1', '<pppoe-alice>']);
    expect(names('nothing')).toEqual([]);
  });

  it('says what an interface is, and how many sessions were left out', () => {
    expect(interfaceDetail(list[3])).toBe('192.0.2.1/25, 198.51.100.1/24');
    expect(interfaceDetail(list[4])).toBe('bridge port · disabled');
    expect([sessionCount(0), sessionCount(1), sessionCount(12)]).toEqual([null, '1 PPPoE session', '12 PPPoE sessions']);
  });

  it('filters 5,000 interfaces well within a keystroke', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ name: `vlan${i}`, type: 'vlan', addresses: [`10.0.${i % 250}.1/24`] }));
    const t = performance.now();
    expect(filterInterfaces(many, 'vlan 499').length).toBeGreaterThan(0);
    expect(performance.now() - t).toBeLessThan(200);
  });
});
