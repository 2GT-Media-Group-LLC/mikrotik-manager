import { pickLeases, pickHostEntry, hostEntryKey, type HostEntry } from '../clientEntryPick';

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
