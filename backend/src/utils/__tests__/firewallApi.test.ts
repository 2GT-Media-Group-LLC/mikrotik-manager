import { cleanMac, opnsenseArp, opnsenseLeases, pfsenseArp, pfsenseLeases, pfrestArp, pfrestLeases, mergeHosts } from '../firewallApi';

describe('firewall APIs (#595)', () => {
  it('pulls a MAC out of text that carries more', () => {
    expect(cleanMac('AA:BB:CC:DD:EE:01 <small>(Apple, Inc.)</small>')).toBe('aa:bb:cc:dd:ee:01');
    expect(cleanMac('incomplete')).toBeNull();
    expect(cleanMac('ff:ff:ff:ff:ff:ff')).toBeNull();
  });

  it('reads OPNsense\'s ARP table, skipping expired entries, and its older array form', () => {
    expect(opnsenseArp({ rows: [
      { ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', hostname: 'phone', expired: false },
      { ip: '192.168.1.51', mac: 'aa:bb:cc:dd:ee:02', hostname: '', expired: true },
      // The firewall's own LAN interface, as OPNsense 25.7 lists it.
      { mac: '52:54:00:12:34:56', ip: '192.168.1.1', intf: 'vtnet0', expired: false, expires: -1, permanent: true, hostname: '' },
    ] })).toEqual([{ ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', hostname: 'phone', from: 'arp' }]);
    expect(opnsenseArp([{ ip: '10.0.0.5', mac: 'aa:bb:cc:dd:ee:03', hostname: '' }])).toHaveLength(1);
  });

  it('reads OPNsense leases from ISC (mac), Kea and dnsmasq (hwaddr), skipping free and expired', () => {
    const hosts = opnsenseLeases({ rows: [
      { address: '192.168.1.100', mac: 'aa:bb:cc:dd:ee:10', hostname: 'laptop', state: 'active' },
      { address: '192.168.1.101', mac: 'aa:bb:cc:dd:ee:11', hostname: 'old', state: 'expired' },
      { address: '192.168.1.102', hwaddr: 'aa:bb:cc:dd:ee:12', hostname: 'nas' },
    ] });
    expect(hosts.map((h) => `${h.ip} ${h.mac} ${h.hostname}`)).toEqual(['192.168.1.100 aa:bb:cc:dd:ee:10 laptop', '192.168.1.102 aa:bb:cc:dd:ee:12 nas']);
  });

  it('reads pfSense 26.07\'s ARP table and leases', () => {
    expect(pfsenseArp({ arp: [{ ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', interface: 'LAN', expires: '1185', dnsresolve: 'phone.home.arpa' }] }))
      .toEqual([{ ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', hostname: null, from: 'arp' }]);
    expect(pfsenseLeases({ v4leases: [{ ip: '192.168.1.100', mac: 'aa:bb:cc:dd:ee:10', host: 'laptop', state: 'active', type: 'dynamic' }], v6leases: [] }))
      .toEqual([{ ip: '192.168.1.100', mac: 'aa:bb:cc:dd:ee:10', hostname: 'laptop', from: 'lease' }]);
  });

  it('reads the REST API package\'s ARP table and leases', () => {
    expect(pfrestArp({ data: [{ ip_address: '192.168.1.50', mac_address: 'AA:BB:CC:DD:EE:01 <small>(Apple, Inc.)</small>', hostname: 'phone', expires: 'Expires in 1185 seconds' }] }))
      .toEqual([{ ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', hostname: 'phone', from: 'arp' }]);
    expect(pfrestLeases({ data: [
      { ip: '192.168.1.100', mac: 'aa:bb:cc:dd:ee:10', hostname: 'laptop', active_status: 'active' },
      { ip: '192.168.1.101', mac: 'aa:bb:cc:dd:ee:11', hostname: 'old-tv', active_status: 'expired' },
    ] })).toHaveLength(1);
  });

  it('prefers the ARP table\'s address and a lease\'s name', () => {
    const { ips, names } = mergeHosts([
      { ip: '192.168.1.60', mac: 'aa:bb:cc:dd:ee:01', hostname: null, from: 'arp' },
      { ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', hostname: 'phone', from: 'lease' },
      { ip: '192.168.1.70', mac: 'aa:bb:cc:dd:ee:02', hostname: 'tv', from: 'lease' },
    ]);
    expect([...ips]).toEqual([['aa:bb:cc:dd:ee:01', '192.168.1.60'], ['aa:bb:cc:dd:ee:02', '192.168.1.70']]);
    expect(names.get('aa:bb:cc:dd:ee:01')).toBe('phone');
  });
});
