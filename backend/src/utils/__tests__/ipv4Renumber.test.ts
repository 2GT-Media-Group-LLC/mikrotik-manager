import { cidrText, moveAddress, moveAddressList, moveNetwork, moveRanges, parseCidr } from '../ipv4Renumber';

const from = parseCidr('192.168.88.1/24')!;
const to = parseCidr('10.0.5.1/24')!;

describe('ipv4Renumber', () => {
  it('parses an address on a subnet as the subnet', () => {
    expect(cidrText(from)).toBe('192.168.88.0/24');
    expect(parseCidr('10.1.2.3')).toEqual({ base: parseCidr('10.1.2.3/32')!.base, prefix: 32 });
    for (const bad of ['10.0.0.256/24', '10.0.0.1/33', '10.0.0/24', 'x', '10.0.0.1/24/1', '10.0.0.1/']) expect(parseCidr(bad)).toBeNull();
  });

  it('moves an address to the same place in the new subnet', () => {
    expect(moveAddress('192.168.88.1', from, to)).toBe('10.0.5.1');
    expect(moveAddress('192.168.88.254', from, to)).toBe('10.0.5.254');
    expect(moveAddress('192.168.89.1', from, to)).toBeNull(); // not in the old subnet
    expect(moveAddress('192.168.88.200', from, parseCidr('10.0.5.0/25')!)).toBeNull(); // doesn't fit
    expect(moveAddress('192.168.88.100', from, parseCidr('172.16.0.0/16')!)).toBe('172.16.0.100');
  });

  it('moves the addresses of a list that are in the old subnet and keeps the rest', () => {
    expect(moveAddressList('192.168.88.1, 8.8.8.8', from, to)).toBe('10.0.5.1,8.8.8.8');
    expect(moveAddressList('', from, to)).toBe('');
    expect(moveAddressList('192.168.88.200', from, parseCidr('10.0.5.0/25')!)).toBeNull();
  });

  it('moves pool ranges, single addresses included', () => {
    expect(moveRanges('192.168.88.10-192.168.88.254', from, to)).toBe('10.0.5.10-10.0.5.254');
    expect(moveRanges('192.168.88.10-192.168.88.20,192.168.88.30', from, to)).toBe('10.0.5.10-10.0.5.20,10.0.5.30');
    expect(moveRanges('192.168.88.10-192.168.90.20', from, to)).toBeNull();
    expect(moveRanges('', from, to)).toBeNull();
  });

  it('moves a network inside the old subnet, the subnet itself taking the new prefix', () => {
    expect(moveNetwork('192.168.88.0/24', from, to)).toBe('10.0.5.0/24');
    expect(moveNetwork('192.168.88.0/24', from, parseCidr('10.9.0.1/16')!)).toBe('10.9.0.0/16');
    expect(moveNetwork('192.168.88.128/25', from, to)).toBe('10.0.5.128/25');
    expect(moveNetwork('192.168.0.0/16', from, to)).toBeNull();
    expect(moveNetwork('192.168.89.0/24', from, to)).toBeNull();
  });
});
