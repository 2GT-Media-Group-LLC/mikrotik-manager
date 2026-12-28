import { walkFile, isLeftOut, Masker, formatValue } from '../snmpWalkFile';
import { identify, enterpriseOf } from '../snmpVendors';

const meta = (over = {}) => ({
  at: new Date('2026-12-12T00:00:00Z'), agent: 'Ubiquiti UniFi EFG', objectId: '1.3.6.1.4.1.8072.3.2.10', complete: true,
  addresses: ['192.168.0.1'], words: [{ find: 'secretcommunity', put: '(community)' }, { find: 'gw.home.lan', put: '(name)' }], ...over,
});

describe('SNMP walk file', () => {
  it('leaves out tables of addresses and connections', () => {
    expect(isLeftOut('1.3.6.1.2.1.4.22.1.2.5.192.168.0.10')).toBe('1.3.6.1.2.1.4.22');
    expect(isLeftOut('1.3.6.1.2.1.55.1.12.1.2')).toBe('1.3.6.1.2.1.55');
    expect(isLeftOut('1.3.6.1.2.1.4.3.0')).toBeNull();
    expect(isLeftOut('1.3.6.1.2.1.2.2.1.2.1')).toBeNull();
    // A prefix only matches whole components: 4.200 isn't 4.20.
    expect(isLeftOut('1.3.6.1.2.1.4.200.1')).toBeNull();
  });

  it('masks addresses the same way each time, in values, text and indexes', () => {
    const out = walkFile([
      { oid: '1.3.6.1.2.1.1.1.0', type: 4, value: Buffer.from('Linux gw.home.lan 5.15 from 10.1.2.3 v7.2.3.4 at 12:30:45') },
      { oid: '1.3.6.1.2.1.1.5.0', type: 4, value: Buffer.from('gw.home.lan') },
      { oid: '1.3.6.1.2.1.2.2.1.6.3', type: 4, value: Buffer.from([0xd8, 0xb3, 0x70, 0x01, 0x02, 0x03]) },
      { oid: '1.3.6.1.4.1.12356.1.2.10.0', type: 64, value: '10.1.2.3' },
      { oid: '1.3.6.1.4.1.12356.1.2.11.10.1.2.3', type: 2, value: 7 },
      { oid: '1.3.6.1.4.1.12356.1.2.12.0', type: 64, value: '255.255.255.0' },
      { oid: '1.3.6.1.4.1.12356.1.2.13.0', type: 4, value: Buffer.from('peer 2001:db8:1234::5 mac d8:b3:70:01:02:03 key secretcommunity') },
      { oid: '1.3.6.1.4.1.12356.1.2.14.0', type: 70, value: Buffer.from([1, 0]) },
      { oid: '1.3.6.1.4.1.12356.1.2.15.192.168.0.1', type: 66, value: 5 },
      { oid: '1.3.6.1.2.1.31.1.1.1.18.3', type: 4, value: Buffer.from('Smith residence') },
    ], meta());
    const body = out.split('\n').filter((l) => !l.startsWith('#')).join('\n');
    expect(body).not.toMatch(/10\.1\.2\.3|192\.168\.0\.1|d8:b3:70|D8 B3 70|1234::5|secretcommunity|gw\.home|Smith/i);
    expect(body).toContain('.1.3.6.1.2.1.1.1.0 = STRING: "Linux (name) 5.15 from 192.0.2.2 v7.2.3.4 at 12:30:45"');
    expect(body).toContain('.1.3.6.1.2.1.1.5.0 = STRING: "(removed)"');
    expect(body).toContain('.1.3.6.1.2.1.2.2.1.6.3 = Hex-STRING: 02 00 00 00 00 01');
    expect(body).toContain('.1.3.6.1.4.1.12356.1.2.10.0 = IpAddress: 192.0.2.2');
    expect(body).toContain('.1.3.6.1.4.1.12356.1.2.11.192.0.2.2 = INTEGER: 7');
    expect(body).toContain('= IpAddress: 255.255.255.0');
    expect(body).toContain('STRING: "peer 2001:db8::1 mac 02:00:00:00:00:01 key (community)"');
    expect(body).toContain('= Counter64: 256');
    expect(body).toContain('.1.3.6.1.4.1.12356.1.2.15.192.0.2.1 = Gauge32: 5');
    expect(body).toContain('.1.3.6.1.2.1.31.1.1.1.18.3 = STRING: "(removed)"');
    expect(out).toMatch(/^# SNMP walk saved by MikroMan, 2026-12-12/);
    expect(out).toContain('Read the file before you share it.');
  });

  it('masks a MAC written as text in an index, and removes client host names (#607)', () => {
    const idx = (mac: string) => `17.${[...mac].map((ch) => ch.charCodeAt(0)).join('.')}`;
    const out = walkFile([
      { oid: `1.3.6.1.4.1.42397.1.1.3.3.1.1.${idx('ec:74:d7:a9:dc:e2')}`, type: 4, value: Buffer.from('ec:74:d7:a9:dc:e2') },
      { oid: `1.3.6.1.4.1.42397.1.1.3.3.1.5.${idx('ec:74:d7:a9:dc:e2')}`, type: 2, value: -48 },
      // One only in an index: still masked, with the same stand-in each time.
      { oid: `1.3.6.1.4.1.42397.1.1.3.3.1.6.${idx('EC:74:D7:AA:00:36')}`, type: 67, value: 5 },
      { oid: `1.3.6.1.4.1.42397.1.1.3.3.1.8.${idx('ec:74:d7:a9:dc:e2')}`, type: 4, value: Buffer.from('Johns-iPhone') },
      { oid: '1.3.6.1.4.1.42397.1.1.2.2.0', type: 4, value: Buffer.from('Lobby AP') },
      // A short string index that isn't an address stays as it is.
      { oid: '1.3.6.1.4.1.42397.1.1.3.1.1.2.5.119.105.102.105.48', type: 2, value: 1 },
    ], meta());
    const body = out.split('\n').filter((l) => !l.startsWith('#')).join('\n');
    expect(body).not.toMatch(/ec:74|101\.99\.58\.55\.52|69\.67\.58\.55\.52|Johns|Lobby/i);
    expect(body).toContain(`.1.3.6.1.4.1.42397.1.1.3.3.1.1.${idx('02:00:00:00:00:01')} = STRING: "02:00:00:00:00:01"`);
    expect(body).toContain(`.1.3.6.1.4.1.42397.1.1.3.3.1.5.${idx('02:00:00:00:00:01')} = INTEGER: -48`);
    expect(body).toContain(`.1.3.6.1.4.1.42397.1.1.3.3.1.6.${idx('02:00:00:00:00:02')} = Timeticks: (5)`);
    expect(body).toContain(`.1.3.6.1.4.1.42397.1.1.3.3.1.8.${idx('02:00:00:00:00:01')} = STRING: "(removed)"`);
    expect(body).toContain('.1.3.6.1.4.1.42397.1.1.2.2.0 = STRING: "(removed)"');
    expect(body).toContain('.1.3.6.1.4.1.42397.1.1.3.1.1.2.5.119.105.102.105.48 = INTEGER: 1');
  });

  it('masks MACs inside bridge ids and other values, and removes serial numbers (#607)', () => {
    const mac = [0x04, 0xf4, 0x1c, 0x01, 0x02, 0x03];
    const other = [0x18, 0xfd, 0x74, 0x0a, 0x0b, 0x0c];
    const row = (oid: string, value: Buffer | string) => ({ oid, type: 4, value: Buffer.from(value as string) });
    const out = walkFile([
      // Before the MAC itself is reached.
      row('1.3.6.1.2.1.1.1.0', 'switch 04f4-1c01-0203, S/N HX2024A00017, build 2024-1231-0800x'),
      row('1.3.6.1.2.1.2.2.1.6.1', Buffer.from(mac)),
      // All six bytes are letters: still a MAC there.
      row('1.3.6.1.2.1.2.2.1.6.2', 'DL-abc'),
      row('1.3.6.1.2.1.17.2.5.0', Buffer.from([0x80, 0, ...other])),
      row('1.3.6.1.2.1.17.2.15.1.8.1', Buffer.from([0x80, 0, ...mac])),
      row('1.3.6.1.2.1.17.2.15.1.8.2', Buffer.from([0x80, 0, 0, 0, 0, 0, 0, 0])),
      row('1.3.6.1.2.1.47.1.1.1.1.11.1', 'HX2024A00017'),
      row('1.3.6.1.2.1.47.1.1.1.1.15.1', 'Smith rack 2'),
      row('1.3.6.1.2.1.47.1.2.1.1.7.1', Buffer.from([0x80, 0, 0x07, 0xdb, 3, ...mac])),
      row('1.3.6.1.4.1.9999.1', '04f41c010203'),
      // A date, not a bridge id.
      row('1.3.6.1.4.1.9999.2', Buffer.from([0x07, 0xea, 12, 28, 15, 0, 37, 0])),
    ], meta());
    const body = out.split('\n').filter((l) => !l.startsWith('#')).join('\n');
    expect(body).not.toMatch(/F4 1C|FD 74|1c01|f41c|HX2024|Smith|DL-/i);
    expect(body).toContain('"switch 0200-0000-0001, S/N (serial), build 2024-1231-0800x"');
    expect(body).toContain('.17.2.5.0 = Hex-STRING: 80 00 02 00 00 00 00 03');
    expect(body).toContain('.17.2.15.1.8.1 = Hex-STRING: 80 00 02 00 00 00 00 01');
    expect(body).toContain('.17.2.15.1.8.2 = Hex-STRING: 80 00 00 00 00 00 00 00');
    expect(body).toContain('= Hex-STRING: 80 00 07 DB 03 02 00 00 00 00 01');
    expect(body).toContain('.9999.1 = STRING: "020000000001"');
    expect(body).toContain('.9999.2 = Hex-STRING: 07 EA 0C 1C 0F 00 25 00');
    expect(isLeftOut('1.3.6.1.4.1.2011.5.25.42.2.1.3.1.4.4.244.28.1.2.3.10')).toBe('1.3.6.1.4.1.2011.5.25.42.2.1');
  });

  it('says when the walk stopped early', () => {
    expect(walkFile([], meta({ complete: false }))).toContain('Stopped early');
  });

  it('writes the other value types like snmpwalk', () => {
    const m = new Masker();
    expect(formatValue({ oid: '1.3.6.1.2.1.1.3.0', type: 67, value: 12345 }, m)).toBe('Timeticks: (12345)');
    expect(formatValue({ oid: '1.3.6.1.2.1.1.2.0', type: 6, value: '1.3.6.1.4.1.8072.3.2.10' }, m)).toBe('OID: .1.3.6.1.4.1.8072.3.2.10');
    expect(formatValue({ oid: '1.3.6.1.2.1.2.2.1.10.1', type: 65, value: 99 }, m)).toBe('Counter32: 99');
    expect(formatValue({ oid: '1.3.6.1.4.1.9.1', type: 4, value: Buffer.from([1, 2, 3]) }, m)).toBe('Hex-STRING: 01 02 03');
    expect(formatValue({ oid: '1.3.6.1.4.1.9.2', type: 4, value: Buffer.from('say "hi"\n') }, m)).toBe('STRING: "say \\"hi\\"\\n"');
    // A binary IPv6 InetAddress.
    const v6 = Buffer.from([0x20, 0x01, 0x0d, 0xb8, 0x12, 0x34, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
    expect(formatValue({ oid: '1.3.6.1.4.1.9.3', type: 4, value: v6 }, m)).toBe('Hex-STRING: 20 01 0D B8 00 00 00 00 00 00 00 00 00 00 00 01');
  });
});

describe('SNMP vendors', () => {
  it('takes the maker from the enterprise number', () => {
    expect(enterpriseOf('.1.3.6.1.4.1.25461.2.3.38')).toBe(25461);
    expect(enterpriseOf('1.3.6.1.2.1.1')).toBeNull();
    expect(identify('1.3.6.1.4.1.25461.2.3.38', 'Palo Alto Networks PA-440 series firewall').vendor).toBe('Palo Alto Networks');
    expect(identify('1.3.6.1.4.1.9.1.2114', 'Cisco Adaptive Security Appliance Version 9.16').vendor).toBe('Cisco');
  });

  it('reads sysDescr for systems on a stock agent', () => {
    expect(identify('1.3.6.1.4.1.12325.1.1.2.1.1', 'pfSense fw.example 2.7.2-RELEASE FreeBSD 14.0-CURRENT amd64')).toMatchObject({ vendor: 'Netgate', product: 'pfSense' });
    expect(identify('1.3.6.1.4.1.8072.3.2.8', 'OPNsense.localdomain 24.7 FreeBSD 14.1')).toMatchObject({ vendor: 'Deciso', product: 'OPNsense' });
    expect(identify('1.3.6.1.4.1.8072.3.2.10', 'Linux router 6.6.0')).toMatchObject({ vendor: null, product: null });
    // The maker's own number wins over a word in the text.
    expect(identify('1.3.6.1.4.1.9.1.1', 'Cisco IOS, runs Windows-compatible tools').vendor).toBe('Cisco');
  });
});
