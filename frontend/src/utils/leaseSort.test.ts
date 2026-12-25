import { describe, expect, it } from 'vitest';
import { sortLeases } from './leaseSort';

const lease = (address: string, mac: string, host = '', dynamic = 'true') => ({ address, 'mac-address': mac, 'host-name': host, dynamic });
const rows = [
  lease('192.0.2.10', '02:00:00:00:00:1E', 'cam10'), lease('192.0.2.9', '02:00:00:00:00:A0', 'cam9', 'false'),
  lease('', '02:00:00:00:00:02', ''), lease('192.0.2.100', '02:00:00:00:01:00', 'Printer', 'false'),
];
const by = (column: Parameters<typeof sortLeases>[1]['by'], dir: 'asc' | 'desc' = 'asc') => sortLeases(rows, { by: column, dir }).map((l) => l.address);

describe('sortLeases', () => {
  it('sorts addresses as numbers, with blanks last either way', () => {
    expect(by('address')).toEqual(['192.0.2.9', '192.0.2.10', '192.0.2.100', '']);
    expect(by('address', 'desc')).toEqual(['192.0.2.100', '192.0.2.10', '192.0.2.9', '']);
  });
  it('sorts MACs as hex, names as people read them, and static from dynamic', () => {
    expect(by('client')).toEqual(['', '192.0.2.10', '192.0.2.9', '192.0.2.100']);
    expect(by('hostname')).toEqual(['192.0.2.9', '192.0.2.10', '192.0.2.100', '']);
    expect(by('type').slice(0, 2)).toEqual(['', '192.0.2.10']);
    expect(by('type', 'desc').slice(0, 2)).toEqual(['192.0.2.9', '192.0.2.100']);
  });
  it('sorts IPv6 bindings by DUID and address, and leaves the list it was given alone', () => {
    const v6 = [{ address: '2001:db8::10', duid: '0xb' }, { address: '2001:db8::9', duid: '0xa' }];
    expect(sortLeases(v6, { by: 'address', dir: 'asc' }).map((l) => l.address)).toEqual(['2001:db8::9', '2001:db8::10']);
    expect(sortLeases(v6, { by: 'client', dir: 'desc' })[0].duid).toBe('0xb');
    expect(v6[0].duid).toBe('0xb');
  });
});
