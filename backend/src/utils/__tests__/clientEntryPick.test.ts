import { pickArp, inSubnet, pickLeases, pickHostEntry, hostEntryKey, type HostEntry } from '../clientEntryPick';

const MAC = '02:00:00:00:64:01';

describe('pickLeases (#646)', () => {
  // The order RouterOS listed them in the lab: the old subnet's lease last.
  const leases = [
    { 'mac-address': MAC.toUpperCase(), address: '192.0.2.50', status: 'bound', 'last-seen': '1m59s', 'host-name': 'laptop' },
    { 'mac-address': MAC.toUpperCase(), address: '198.51.100.50', status: 'bound', 'last-seen': '7m59s', 'host-name': '' },
  ];

  it('takes the lease the device has live in ARP', () => {
    const live = (mac: string) => (mac === MAC ? '198.51.100.50' : undefined);
    expect(pickLeases(leases, live).get(MAC)).toEqual({ address: '198.51.100.50', hostname: 'laptop' });
  });

  it('otherwise takes the lease seen most recently, not the last listed', () => {
    expect(pickLeases([...leases].reverse(), () => undefined).get(MAC)?.address).toBe('192.0.2.50');
    expect(pickLeases(leases, () => undefined).get(MAC)?.address).toBe('192.0.2.50');
  });

  it('puts a bound lease before a waiting one', () => {
    const l = [
      { 'mac-address': MAC, address: '192.0.2.60', status: 'waiting', 'last-seen': '5s' },
      { 'mac-address': MAC, address: '192.0.2.61', status: 'bound', 'last-seen': '1h' },
    ];
    expect(pickLeases(l, () => undefined).get(MAC)?.address).toBe('192.0.2.61');
  });

  it('keeps one lease per MAC as before', () => {
    const l = [
      { 'mac-address': 'AA:BB:CC:00:00:01', address: '192.0.2.10', status: 'bound', comment: 'printer' },
      { 'mac-address': 'AA:BB:CC:00:00:02', address: '192.0.2.11', 'last-seen': 'never' },
    ];
    const out = pickLeases(l, () => undefined);
    expect(out.get('aa:bb:cc:00:00:01')).toEqual({ address: '192.0.2.10', hostname: 'printer' });
    expect(out.get('aa:bb:cc:00:00:02')).toEqual({ address: '192.0.2.11', hostname: '' });
  });
});

describe('pickHostEntry (#646)', () => {
  const oldPort: HostEntry = { port: 'ether4', vid: 10 };
  const uplink: HostEntry = { port: 'ether3', vid: 20 };

  it('goes with the entry that has just appeared, whatever the list order', () => {
    const before = new Set([hostEntryKey(oldPort)]);
    expect(pickHostEntry([oldPort, uplink], before, oldPort)).toEqual(uplink);
    expect(pickHostEntry([uplink, oldPort], before, oldPort)).toEqual(uplink);
  });

  it('keeps its choice while both stay listed', () => {
    const both = new Set([hostEntryKey(oldPort), hostEntryKey(uplink)]);
    expect(pickHostEntry([uplink, oldPort], both, uplink)).toEqual(uplink);
    expect(pickHostEntry([oldPort, uplink], both, uplink)).toEqual(uplink);
  });

  it('after a restart keeps the stored entry, else the last listed', () => {
    expect(pickHostEntry([uplink, oldPort], undefined, uplink)).toEqual(uplink);
    expect(pickHostEntry([uplink, oldPort], undefined, undefined)).toEqual(oldPort);
    expect(pickHostEntry([uplink, oldPort], undefined, { port: 'ether9', vid: 1 })).toEqual(oldPort);
  });

  it('the VLAN the client is live in comes first, even when nothing is new', () => {
    // Back on its old port before the old entry aged out: both were listed.
    const both = new Set([hostEntryKey(oldPort), hostEntryKey(uplink)]);
    expect(pickHostEntry([oldPort, uplink], both, uplink, 10)).toEqual(oldPort);
    expect(pickHostEntry([oldPort, uplink], both, oldPort, 20)).toEqual(uplink);
  });

  it('ignores a live VLAN none of the entries is in', () => {
    const before = new Set([hostEntryKey(oldPort)]);
    expect(pickHostEntry([oldPort, uplink], before, oldPort, 30)).toEqual(uplink);
  });

  it('a single entry is simply that entry', () => {
    expect(pickHostEntry([oldPort], new Set([hostEntryKey(uplink)]), uplink)).toEqual(oldPort);
  });
});

describe('pickArp (#646)', () => {
  const subnets = [
    { address: '192.0.2.1/24', interface: 'VLAN10' },
    { address: '198.51.100.1/24', interface: 'VLAN12' },
  ];
  const mac = '02:00:00:00:64:01';
  const arp = (address: string, iface: string, status: string) => ({ 'mac-address': mac.toUpperCase(), address, interface: iface, status });

  it("takes the reachable address over a permanent one left from the client's old lease", () => {
    const picks = pickArp([arp('198.51.100.49', 'VLAN12', 'reachable'), arp('192.0.2.96', 'VLAN10', 'permanent')], subnets);
    expect(picks.get(mac)).toEqual({ address: '198.51.100.49', interface: 'VLAN12' });
  });

  it("takes the address in the interface's subnet over a container bridge's", () => {
    const picks = pickArp([arp('172.17.0.1', 'VLAN12', 'reachable'), arp('198.51.100.49', 'VLAN12', 'reachable')], subnets);
    expect(picks.get(mac)?.address).toBe('198.51.100.49');
  });

  it('takes a live entry over a stale one, and the first of equals', () => {
    expect(pickArp([arp('192.0.2.5', 'VLAN10', 'stale'), arp('192.0.2.6', 'VLAN10', 'reachable')], subnets).get(mac)?.address).toBe('192.0.2.6');
    expect(pickArp([arp('192.0.2.5', 'VLAN10', 'reachable'), arp('192.0.2.6', 'VLAN10', 'reachable')], subnets).get(mac)?.address).toBe('192.0.2.5');
  });

  it('takes the address whose lease was seen last when the DHCP server keeps both permanent', () => {
    const lease = (address: string, seen: string) => ({ 'mac-address': mac.toUpperCase(), address, 'active-address': address, status: 'bound', 'last-seen': seen });
    const entries = [arp('192.0.2.199', 'VLAN10', 'permanent'), arp('198.51.100.199', 'VLAN12', 'permanent')];
    expect(pickArp(entries, subnets, [lease('192.0.2.199', '2m32s'), lease('198.51.100.199', '33s')]).get(mac)?.address).toBe('198.51.100.199');
    expect(pickArp(entries, subnets, [lease('192.0.2.199', '5s'), lease('198.51.100.199', '1h')]).get(mac)?.address).toBe('192.0.2.199');
    // A reachable entry still beats a lease seen more recently.
    expect(pickArp([arp('192.0.2.199', 'VLAN10', 'permanent'), arp('198.51.100.199', 'VLAN12', 'reachable')], subnets,
      [lease('192.0.2.199', '1s'), lease('198.51.100.199', '1h')]).get(mac)?.address).toBe('198.51.100.199');
  });

  it('counts an entry with no status (RouterOS 6) as confirmed, and an interface with no known subnet as fitting', () => {
    expect(pickArp([arp('192.0.2.96', 'VLAN10', 'permanent'), arp('203.0.113.7', 'ether5', '')], subnets).get(mac)?.address).toBe('203.0.113.7');
  });
});

describe('inSubnet', () => {
  it('checks IPv4 addresses against a prefix', () => {
    expect(inSubnet('192.0.2.77', '192.0.2.1/24')).toBe(true);
    expect(inSubnet('192.0.3.1', '192.0.2.1/24')).toBe(false);
    expect(inSubnet('10.1.2.3', '0.0.0.0/0')).toBe(true);
    expect(inSubnet('192.0.2.1', '192.0.2.1')).toBe(true);
    expect(inSubnet('2001:db8::1', '192.0.2.1/24')).toBeNull();
    expect(inSubnet('192.0.2.1', '192.0.2.1/33')).toBeNull();
    expect(inSubnet('256.0.0.1', '192.0.2.1/24')).toBeNull();
  });
});
