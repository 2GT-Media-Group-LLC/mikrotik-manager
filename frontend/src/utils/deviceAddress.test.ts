import { describe, it, expect } from 'vitest';
import {
  isValidDeviceAddress, isValidIPv4, isValidIPv6, isValidHostname,
  isPrivateIp, classifyAddress, splitAddressAndPort, addressFieldValue, stripIPv6Brackets, shortAddress,
} from './deviceAddress';

describe('isValidDeviceAddress', () => {
  it('accepts a LAN IPv4 address', () => {
    expect(isValidDeviceAddress('192.168.88.1')).toBe(true);
  });

  it('accepts a public IPv4 address', () => {
    expect(isValidDeviceAddress('203.0.113.5')).toBe(true);
  });

  it('accepts a hostname', () => {
    expect(isValidDeviceAddress('router.example.com')).toBe(true);
  });

  it('accepts a DDNS-style hostname', () => {
    expect(isValidDeviceAddress('abc123.sn.mynetname.net')).toBe(true);
  });

  it('accepts a bare IPv6 address', () => {
    expect(isValidDeviceAddress('2001:db8::1')).toBe(true);
    expect(isValidDeviceAddress('::1')).toBe(true);
  });

  it('rejects an out-of-range dotted quad rather than treating it as a hostname', () => {
    expect(isValidDeviceAddress('999.999.999.999')).toBe(false);
  });

  it('rejects garbage', () => {
    expect(isValidDeviceAddress('not a host!!')).toBe(false);
    expect(isValidDeviceAddress('')).toBe(false);
  });
});

describe('isValidIPv4 / isValidIPv6 / isValidHostname', () => {
  it('classify each shape correctly', () => {
    expect(isValidIPv4('10.0.0.1')).toBe(true);
    expect(isValidIPv4('10.0.0.1.1')).toBe(false);
    expect(isValidIPv6('fe80::1')).toBe(true);
    expect(isValidIPv6('10.0.0.1')).toBe(false);
    expect(isValidHostname('switch-1.lan')).toBe(true);
    expect(isValidHostname('10.0.0.1')).toBe(false);
  });
});

describe('isPrivateIp / classifyAddress', () => {
  it('flags RFC1918 and loopback ranges as private', () => {
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('10.1.2.3')).toBe(true);
    expect(isPrivateIp('127.0.0.1')).toBe(true);
  });

  it('does not flag a public IP as private', () => {
    expect(isPrivateIp('203.0.113.5')).toBe(false);
  });

  it('classifies address kinds for the plaintext-credentials hint', () => {
    expect(classifyAddress('192.168.1.1')).toBe('private');
    expect(classifyAddress('203.0.113.5')).toBe('public');
    expect(classifyAddress('router.example.com')).toBe('hostname');
  });
});

describe('splitAddressAndPort', () => {
  it('pulls host and port out of a pasted URL', () => {
    expect(splitAddressAndPort('https://1.2.3.4:8729/')).toEqual({ address: '1.2.3.4', port: 8729 });
  });

  it('pulls host and port out of a bracketed IPv6 URL', () => {
    expect(splitAddressAndPort('[2001:db8::1]:8729')).toEqual({ address: '2001:db8::1', port: 8729 });
  });

  it('splits a bare host:port', () => {
    expect(splitAddressAndPort('192.168.1.1:8728')).toEqual({ address: '192.168.1.1', port: 8728 });
  });

  it('leaves a plain address untouched', () => {
    expect(splitAddressAndPort('router.example.com')).toEqual({ address: 'router.example.com' });
  });

  it('leaves a bare IPv6 address untouched (no ambiguous trailing port)', () => {
    expect(splitAddressAndPort('2001:db8::1')).toEqual({ address: '2001:db8::1' });
  });
});

// #178: a bracketed IPv6 address without a port stayed in the field with its
// brackets and failed validation.
describe('addressFieldValue', () => {
  it('unwraps a bracketed IPv6 address with no port', () => {
    expect(addressFieldValue('[2001:db8::1]')).toEqual({ address: '2001:db8::1' });
    expect(isValidDeviceAddress(addressFieldValue('[2001:db8::1]').address)).toBe(true);
  });

  it('unwraps a bracketed IPv6 address and moves its port', () => {
    expect(addressFieldValue('[2001:db8::1]:8729')).toEqual({ address: '2001:db8::1', port: 8729 });
  });

  it('leaves a bare IPv6 address alone', () => {
    expect(addressFieldValue('2001:db8::1')).toEqual({ address: '2001:db8::1' });
  });

  it('still splits a pasted host:port or URL', () => {
    expect(addressFieldValue('192.168.88.1:8729')).toEqual({ address: '192.168.88.1', port: 8729 });
    expect(addressFieldValue('https://router.lan:8729/')).toEqual({ address: 'router.lan', port: 8729 });
  });

  it('does not rewrite half-typed input', () => {
    expect(addressFieldValue('[2001:db8::1')).toEqual({ address: '[2001:db8::1' });
    expect(addressFieldValue('http://')).toEqual({ address: 'http://' });
    expect(addressFieldValue('192.168.88.1')).toEqual({ address: '192.168.88.1' });
  });
});

describe('stripIPv6Brackets', () => {
  it('removes brackets and nothing else', () => {
    expect(stripIPv6Brackets('[fd00::1]')).toBe('fd00::1');
    expect(stripIPv6Brackets('fd00::1')).toBe('fd00::1');
    expect(stripIPv6Brackets('10.0.0.1')).toBe('10.0.0.1');
  });
});

describe('sameAddress (#178)', () => {
  it('matches differently written forms of one IPv6 address', async () => {
    const { sameAddress } = await import('./deviceAddress');
    expect(sameAddress('2001:db8::1', '2001:0DB8:0:0:0:0:0:1')).toBe(true);
    expect(sameAddress('[2001:db8::1]', '2001:db8::1')).toBe(true);
    expect(sameAddress('2001:db8::1', '2001:db8::2')).toBe(false);
    expect(sameAddress('fe80::1%bridge', 'fe80::1')).toBe(true);
  });
  it('compares IPv4 and names as text', async () => {
    const { sameAddress } = await import('./deviceAddress');
    expect(sameAddress('192.168.0.1', '192.168.0.1')).toBe(true);
    expect(sameAddress('192.168.0.1', '2001:db8::1')).toBe(false);
    expect(sameAddress('Router.local', 'router.local')).toBe(true);
  });
});

describe('hostPort / winboxAddress (#198)', () => {
  it('brackets IPv6 before a port', async () => {
    const { hostPort } = await import('./deviceAddress');
    expect(hostPort('fdfd:abcd:1235:4f39:eb11:c0a7:b1c5:a65c', 8728)).toBe('[fdfd:abcd:1235:4f39:eb11:c0a7:b1c5:a65c]:8728');
    expect(hostPort('[2001:db8::1]', 8729)).toBe('[2001:db8::1]:8729');
    expect(hostPort('192.168.0.51', 8729)).toBe('192.168.0.51:8729');
    expect(hostPort('router.example', 8728)).toBe('router.example:8728');
  });
  it('gives Winbox the address without the API port', async () => {
    const { winboxAddress } = await import('./deviceAddress');
    expect(winboxAddress('2001:db8::1')).toBe('[2001:db8::1]');
    expect(winboxAddress('192.168.0.51')).toBe('192.168.0.51');
  });
});

describe('shortAddress (#635)', () => {
  it('leaves an address that fits as it is', () => {
    expect(shortAddress('192.168.0.1', 22)).toBe('192.168.0.1');
  });

  it('keeps both ends of a long IPv6 address', () => {
    const s = shortAddress('fdd1:ae48:a4e4:999:3a32:7aff:fe5c:1b2a', 22);
    expect(s).toHaveLength(22);
    expect(s.startsWith('fdd1:ae48:a')).toBe(true);
    expect(s.endsWith('fe5c:1b2a')).toBe(true);
    expect(s).toContain('…');
  });

  it('gives nothing for no address, as a topology viewer gets (#645)', () => {
    expect(shortAddress(undefined, 22)).toBe('');
    expect(shortAddress(null, 22)).toBe('');
  });
});
