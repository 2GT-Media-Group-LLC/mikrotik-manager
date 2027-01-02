import { describe, expect, it } from 'vitest';
import { parseLeaseColumnPrefs, visibleLeaseColumns } from './leaseColumns';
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
  it('sorts by the time left, not its text, and by status, with blanks last either way', () => {
    const left = ['1d2h', '9m40s', '', '23h', '2w', '50s'].map((t, i) => ({ address: `192.0.2.${i}`, 'expires-after': t, status: t ? (i % 2 ? 'bound' : 'offered') : 'waiting' }));
    const times = (dir: 'asc' | 'desc') => sortLeases(left, { by: 'expires', dir }).map((l) => l['expires-after']);
    expect(times('asc')).toEqual(['50s', '9m40s', '23h', '1d2h', '2w', '']);
    expect(times('desc')).toEqual(['2w', '1d2h', '23h', '9m40s', '50s', '']);
    expect(sortLeases(left, { by: 'status', dir: 'asc' }).map((l) => l.status)).toEqual(['bound', 'bound', 'bound', 'offered', 'offered', 'waiting']);
  });
  it('sorts IPv6 bindings by DUID and address, and leaves the list it was given alone', () => {
    const v6 = [{ address: '2001:db8::10', duid: '0xb' }, { address: '2001:db8::9', duid: '0xa' }];
    expect(sortLeases(v6, { by: 'address', dir: 'asc' }).map((l) => l.address)).toEqual(['2001:db8::9', '2001:db8::10']);
    expect(sortLeases(v6, { by: 'client', dir: 'desc' })[0].duid).toBe('0xb');
    expect(v6[0].duid).toBe('0xb');
  });
});

describe('the lease columns', () => {
  it('all show until hidden, and the MAC / DUID always does', () => {
    const ids = (raw: string | null) => visibleLeaseColumns(parseLeaseColumnPrefs(raw)).map((c) => c.id);
    expect(ids(null)).toEqual(['client', 'address', 'hostname', 'type', 'expires', 'status']);
    expect(ids('{"hidden":["type","client","gone"]}')).toEqual(['client', 'address', 'hostname', 'expires', 'status']);
  });
});
