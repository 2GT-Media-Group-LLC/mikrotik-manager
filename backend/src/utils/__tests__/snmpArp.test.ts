import { arpMap, ipFromArpOid, macFromBytes, IP_NET_TO_MEDIA_PHYS, IP_NET_TO_PHYSICAL_PHYS } from '../snmpArp';

const mac = (s: string) => Buffer.from(s.split(':').map((h) => parseInt(h, 16)));

describe('ipFromArpOid', () => {
  it('reads ipNetToMedia', () => {
    expect(ipFromArpOid(`${IP_NET_TO_MEDIA_PHYS}.12.192.168.10.20`)).toBe('192.168.10.20');
  });
  it('reads ipNetToPhysical with and without the length', () => {
    expect(ipFromArpOid(`${IP_NET_TO_PHYSICAL_PHYS}.3.1.4.10.0.0.7`)).toBe('10.0.0.7');
    expect(ipFromArpOid(`${IP_NET_TO_PHYSICAL_PHYS}.3.1.10.0.0.7`)).toBe('10.0.0.7');
  });
  it('skips IPv6 and malformed rows', () => {
    expect(ipFromArpOid(`${IP_NET_TO_PHYSICAL_PHYS}.3.2.16.254.128.0.0.0.0.0.0.0.0.0.0.0.0.0.1`)).toBeNull();
    expect(ipFromArpOid(`${IP_NET_TO_MEDIA_PHYS}.12.300.1.1.1`)).toBeNull();
    expect(ipFromArpOid('1.3.6.1.2.1.1.5.0')).toBeNull();
  });
});

describe('macFromBytes', () => {
  it('formats a unicast MAC', () => expect(macFromBytes(mac('00:1a:2b:3c:4d:5e'))).toBe('00:1a:2b:3c:4d:5e'));
  it('drops empty, broadcast, multicast and odd lengths', () => {
    expect(macFromBytes(mac('00:00:00:00:00:00'))).toBeNull();
    expect(macFromBytes(mac('ff:ff:ff:ff:ff:ff'))).toBeNull();
    expect(macFromBytes(mac('01:00:5e:00:00:fb'))).toBeNull();
    expect(macFromBytes(Buffer.from([1, 2, 3]))).toBeNull();
  });
});

it('arpMap joins both tables and leaves out link-local and loopback', () => {
  const m = arpMap([
    { oid: `${IP_NET_TO_MEDIA_PHYS}.12.192.168.10.20`, value: mac('00:1a:2b:3c:4d:5e') },
    { oid: `${IP_NET_TO_PHYSICAL_PHYS}.3.1.4.10.0.0.7`, value: mac('00:1a:2b:3c:4d:5f') },
    { oid: `${IP_NET_TO_MEDIA_PHYS}.12.169.254.1.1`, value: mac('00:1a:2b:3c:4d:60') },
  ]);
  expect([...m]).toEqual([['00:1a:2b:3c:4d:5e', '192.168.10.20'], ['00:1a:2b:3c:4d:5f', '10.0.0.7']]);
});
