import { arpSighting, overdueLeases } from '../arpPresence';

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
