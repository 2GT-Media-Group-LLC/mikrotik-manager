import { arpSighting, overdueLeases, unheardLeaseEntries } from '../arpPresence';

const mac = 'DA:41:00:11:22:33';

describe('arpSighting (#363)', () => {
  it('counts entries the router is talking to now, and static ones', () => {
    for (const status of ['reachable', 'delay', 'probe', 'permanent']) {
      expect(arpSighting({ 'mac-address': mac, status })).toBe('live');
    }
  });

  it('holds a stale entry apart: it can keep a client online, not bring one online', () => {
    expect(arpSighting({ 'mac-address': mac, status: 'stale', complete: 'true' })).toBe('stale');
  });

  it('never counts failed or incomplete entries', () => {
    expect(arpSighting({ 'mac-address': mac, status: 'failed' })).toBe('none');
    expect(arpSighting({ 'mac-address': mac, status: 'incomplete' })).toBe('none');
    expect(arpSighting({ 'mac-address': mac, incomplete: 'true' })).toBe('none');
    expect(arpSighting({ status: 'reachable' })).toBe('none');
  });

  it('keeps RouterOS 6 entries, which have no status, as before', () => {
    expect(arpSighting({ 'mac-address': mac, complete: 'true' })).toBe('live');
  });
});

describe('ARP entries a DHCP server adds for its leases (#703)', () => {
  const m = '02:00:5E:00:53:01';
  const arp = { 'mac-address': m, address: '192.0.2.90', dhcp: 'true', complete: 'true', status: 'permanent' };
  const lease = (seen: string, left: string) => [{ 'mac-address': m, address: '192.0.2.90', 'last-seen': seen, 'expires-after': left }];

  it('is no sighting once the client has stopped renewing', () => {
    expect(arpSighting(arp, overdueLeases(lease('15h14m', '8h46m')))).toBe('none');
  });

  it('is one while it renews, and right up to a late renewal', () => {
    expect(arpSighting(arp, overdueLeases(lease('3h', '21h')))).toBe('live');
    expect(arpSighting(arp, overdueLeases(lease('12h30m', '11h30m')))).toBe('live');
  });

  it('leaves alone a static entry, a reachable one, another address and a lease without times', () => {
    const gone = overdueLeases(lease('15h14m', '8h46m'));
    expect(arpSighting({ ...arp, dhcp: 'false' }, gone)).toBe('live');
    expect(arpSighting({ ...arp, status: 'reachable' }, gone)).toBe('live');
    expect(arpSighting({ ...arp, address: '192.0.2.91' }, gone)).toBe('live');
    expect(overdueLeases([{ 'mac-address': m, address: '192.0.2.90', 'last-seen': 'never' }]).size).toBe(0);
  });
});

describe('a lease entry whose client the bridge no longer hears (#703)', () => {
  const m = '02:00:5E:00:53:01';
  const other = { 'mac-address': '02:00:5E:00:53:02', bridge: 'bridge1', 'on-interface': 'ether2' };
  const vlans = [{ name: 'vlan10', interface: 'bridge1' }, { name: 'inner', interface: 'vlan10' }, { name: 'routed.5', interface: 'ether9' }];
  const arp = (iface: string, more = {}) => ({ 'mac-address': m, address: '192.0.2.90', interface: iface, dhcp: 'true', status: 'permanent', ...more });
  const says = (entry: ReturnType<typeof arp>, hosts: Record<string, string>[]) =>
    arpSighting(entry, overdueLeases([]), unheardLeaseEntries([entry], hosts, vlans));

  it('only holds the client, on the bridge or on a VLAN of it', () => {
    for (const i of ['bridge1', 'vlan10', 'inner']) expect(says(arp(i), [other])).toBe('stale');
    expect(says(arp('vlan10', { status: undefined }), [other])).toBe('stale'); // RouterOS 6
  });

  it('is a sighting while the bridge hears it, whichever way the MAC is written', () => {
    expect(says(arp('vlan10'), [other, { 'mac-address': m.toLowerCase(), bridge: 'bridge1' }])).toBe('live');
  });

  it('stays one where the bridge can’t tell', () => {
    expect(says(arp('routed.5'), [other])).toBe('live');
    expect(says(arp('vlan10'), [])).toBe('live');
    expect(says(arp('vlan10'), [{ 'mac-address': '02:00:5E:00:53:09', bridge: 'bridge1', local: 'true' }])).toBe('live');
    expect(says(arp('vlan10'), [{ ...other, bridge: 'bridge2' }])).toBe('live');
  });

  it('leaves entries added by hand, and ones the router is talking to, alone', () => {
    expect(says(arp('vlan10', { dhcp: 'false' }), [other])).toBe('live');
    expect(says(arp('vlan10', { status: 'reachable' }), [other])).toBe('live');
  });
});
