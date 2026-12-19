import { clientAttachments, isPortLike, type ClientSighting } from '../topologyClients';

const s = (over: Partial<ClientSighting>): ClientSighting => ({
  mac_address: 'AA:BB:CC:00:00:01', device_id: 1, interface_name: 'bridge', client_type: 'wired',
  last_seen: '2026-10-10T12:00:00Z', hostname: null, custom_name: null, ip_address: '10.0.0.5', vendor: null, ...over,
});

// router 1 sees everyone in ARP on "bridge"; switch 2 uplinks to it on sfp1 and has access ports; AP 3.
const uplinks = new Set(['2:sfp1', '1:ether2']);
const types = new Map([['2:ether5', 'ether'], ['2:sfp1', 'ether'], ['1:bridge', 'bridge'], ['3:wifi1', 'wifi']]);

describe('clientAttachments', () => {
  it('puts a wired client on the switch access port, not the router that also sees it', () => {
    const r = clientAttachments([
      s({ device_id: 1, interface_name: 'bridge' }),
      s({ device_id: 2, interface_name: 'ether5', hostname: 'laptop' }),
    ], uplinks, types);
    expect(r).toEqual([{ mac: 'AA:BB:CC:00:00:01', name: 'laptop', ip: '10.0.0.5', deviceId: 2, interface: 'ether5', wireless: false, portKnown: true, behindNeighbour: false, vlan: null, vendor: null, lastSeen: '2026-10-10T12:00:00Z' }]);
  });

  it('puts a wireless client on its AP, though the switch learns it on the AP uplink', () => {
    const r = clientAttachments([
      s({ device_id: 2, interface_name: 'ether5' }),
      s({ device_id: 3, interface_name: 'wifi1', client_type: 'wireless', custom_name: "Rich's phone" }),
    ], uplinks, types);
    expect(r[0]).toMatchObject({ deviceId: 3, wireless: true, name: "Rich's phone", portKnown: true });
  });

  it('ignores a sighting on a port facing another managed device', () => {
    const r = clientAttachments([
      s({ device_id: 2, interface_name: 'sfp1', last_seen: '2026-10-10T13:00:00Z' }),
      s({ device_id: 1, interface_name: 'bridge' }),
    ], uplinks, types);
    expect(r[0]).toMatchObject({ portKnown: false });
  });

  it("takes the name and address from the router's sighting when the AP knows neither (#514)", () => {
    const r = clientAttachments([
      s({ device_id: 1, interface_name: 'bridge', hostname: 'pixel', ip_address: '10.0.0.50', site_id: 7 }),
      s({ device_id: 3, interface_name: 'wifi1', client_type: 'wireless', ip_address: null, site_id: 7 }),
      // Another site's name for the same MAC isn't borrowed.
      s({ device_id: 9, interface_name: 'bridge', hostname: 'elsewhere', ip_address: '10.9.0.9', site_id: 8,
        last_seen: '2026-10-10T13:00:00Z' }),
    ], uplinks, types);
    expect(r[0]).toMatchObject({ deviceId: 3, wireless: true, name: 'pixel', ip: '10.0.0.50' });
  });

  it('falls back to the router when nothing better saw it, marked as a guess', () => {
    const r = clientAttachments([s({ device_id: 1, interface_name: 'bridge', vendor: 'Apple' })], uplinks, types);
    expect(r[0]).toMatchObject({ deviceId: 1, portKnown: false, name: 'Apple' });
  });

  it('settles a tie the way the Clients page does, not by the latest sighting (#646)', () => {
    // Two access-looking ports, both refreshed every poll: the newer one used to win, so the
    // client flipped between devices. The Clients page's order (pick) decides now.
    const both = [
      s({ device_id: 4, interface_name: 'ether2', last_seen: '2026-10-10T12:00:09Z', pick: 2 }),
      s({ device_id: 2, interface_name: 'ether5', last_seen: '2026-10-10T12:00:01Z', pick: '1' }),
    ];
    const t = new Map([...types, ['4:ether2', 'ether']]);
    expect(clientAttachments(both, uplinks, t)[0]).toMatchObject({ deviceId: 2, interface: 'ether5' });
    expect(clientAttachments([...both].reverse(), uplinks, t)[0]).toMatchObject({ deviceId: 2, interface: 'ether5' });
  });

  it('treats MAC case as the same client', () => {
    const r = clientAttachments([s({ mac_address: 'aa:bb:cc:00:00:01' }), s({ mac_address: 'AA:BB:CC:00:00:01', device_id: 2, interface_name: 'ether5' })], uplinks, types);
    expect(r).toHaveLength(1);
  });
});

describe("a client's current address (#646)", () => {
  it("shows the router's current address, not the old one the switch that places it kept", () => {
    const r = clientAttachments([
      s({ device_id: 2, interface_name: 'ether5', ip_address: '192.0.2.96', site_id: 7, ip_pick: 2 }),
      s({ device_id: 1, interface_name: 'bridge', ip_address: '198.51.100.49', site_id: 7, ip_pick: 1 }),
    ], uplinks, types);
    expect(r[0]).toMatchObject({ deviceId: 2, interface: 'ether5', ip: '198.51.100.49' });
  });

  it("doesn't take an address from another site", () => {
    const r = clientAttachments([
      s({ device_id: 2, interface_name: 'ether5', ip_address: '192.0.2.96', site_id: 7, ip_pick: 1 }),
      s({ device_id: 1, interface_name: 'bridge', ip_address: '198.51.100.49', site_id: 8, ip_pick: 1 }),
    ], uplinks, types);
    expect(r[0].ip).toBe('192.0.2.96');
  });
});

describe('clients behind an unmanaged neighbour', () => {
  it('marks a client learned on a port facing an unmanaged switch as behind it, over an ARP sighting', () => {
    const r = clientAttachments([
      s({ device_id: 1, interface_name: 'bridge' }),
      s({ device_id: 8, interface_name: 'ether1' }),
    ], uplinks, new Map([['8:ether1', 'ether']]), new Set(['8:ether1']));
    expect(r[0]).toMatchObject({ deviceId: 8, interface: 'ether1', portKnown: true, behindNeighbour: true });
  });
  it('still prefers a real access port', () => {
    const r = clientAttachments([
      s({ device_id: 8, interface_name: 'ether1' }),
      s({ device_id: 2, interface_name: 'ether5' }),
    ], uplinks, types, new Set(['8:ether1']));
    expect(r[0]).toMatchObject({ deviceId: 2, behindNeighbour: false });
  });
});

describe('isPortLike', () => {
  it('knows ports from bridges and VLANs', () => {
    expect(isPortLike('ether5', 'ether')).toBe(true);
    expect(isPortLike('bridge', 'bridge')).toBe(false);
    expect(isPortLike('vlan10', 'vlan')).toBe(false);
    expect(isPortLike('sfp-sfpplus1')).toBe(true);
    expect(isPortLike('wg0')).toBe(false);
  });
});

import { vlanLabel } from '../topologyClients';

describe('vlanLabel (#296)', () => {
  const types = new Map([['5:vlan-guest', 'vlan'], ['5:ether2', 'ether']]);
  const names = new Map([['5:20', 'guest'], ['5:30', 'VLAN 30'], ['5:40', 'vlan-cams']]);
  it('uses the VLAN interface a client was seen on, by name', () => {
    expect(vlanLabel(5, 'vlan-guest', null, types, names)).toBe('vlan-guest');
  });
  it('otherwise the VLAN id, with a name only when it says more than the id', () => {
    expect(vlanLabel(5, 'ether2', 20, types, names)).toBe('VLAN 20 · guest');
    expect(vlanLabel(5, 'ether2', 30, types, names)).toBe('VLAN 30');
    expect(vlanLabel(5, 'ether2', 40, types, names)).toBe('VLAN 40 · vlan-cams');
    expect(vlanLabel(5, 'ether2', null, types, names)).toBeNull();
  });
});
