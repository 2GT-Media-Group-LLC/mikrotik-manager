import { siblingLinkIds } from '../topologySiblings';

// Chillwifi-dev's site: a router (1) and an AP (2), both on hEX switch 3
// (ether1 and ether3), hear each other's LLDP over management VLAN 99.
// Each end's LLDP goes out from its VLAN interface: AA..01 on 1, AA..02 on 2.
const mac = (id: number) => `AA:00:00:00:00:0${id}`;
const link = (id: number, from: number, to: number, type: string | null = 'vlan') =>
  ({ id, from_device_id: from, to_device_id: to, from_interface_type: type, from_interface_mac: mac(from), neighbor_mac: mac(to) });

describe('siblingLinkIds (Discussion #85)', () => {
  it('drops a VLAN link when a switch sees the two on different ports', () => {
    const sightings = [
      { device_id: 3, mac: 'aa:00:00:00:00:01', port: 'ether1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'ether3' },
    ];
    expect([...siblingLinkIds([link(10, 1, 2), link(11, 2, 1)], sightings)]).toEqual([10, 11]);
  });

  it('keeps it when the switch sees both on one port (they are behind it, possibly cabled)', () => {
    const sightings = [
      { device_id: 3, mac: 'AA:00:00:00:00:01', port: 'sfp1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'sfp1' },
    ];
    expect(siblingLinkIds([link(10, 1, 2)], sightings).size).toBe(0);
  });

  it('keeps a link on a physical port: that is a cable', () => {
    const sightings = [
      { device_id: 3, mac: 'AA:00:00:00:00:01', port: 'ether1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'ether3' },
    ];
    expect(siblingLinkIds([link(10, 1, 2, 'ether')], sightings).size).toBe(0);
  });

  it("ignores either end's own MAC table, and links with no switch evidence", () => {
    const sightings = [
      { device_id: 1, mac: 'AA:00:00:00:00:02', port: 'vlan_mgmt99' },
      { device_id: 2, mac: 'AA:00:00:00:00:01', port: 'mgmt_vlan99' },
    ];
    expect(siblingLinkIds([link(10, 1, 2)], sightings).size).toBe(0);
    expect(siblingLinkIds([link(10, 1, 2)], []).size).toBe(0);
  });

  it("ignores the devices' other MACs: a tunnel or another port seen elsewhere says nothing", () => {
    // Router-mode AP 2 cabled to router 1's ether4 (VLAN 99). Switch 3 sees
    // the router's bridge MAC on sfp1 and the AP's EoIP tunnel MAC on ether8.
    const sightings = [
      { device_id: 3, mac: 'AA:00:00:00:01:FF', port: 'sfp1' },
      { device_id: 3, mac: 'FE:00:00:00:00:22', port: 'ether8' },
      { device_id: 1, mac: 'AA:00:00:00:00:02', port: 'ether4' },
    ];
    expect(siblingLinkIds([link(10, 1, 2), link(11, 2, 1)], sightings).size).toBe(0);
  });

  it('keeps a link when either LLDP MAC is unknown', () => {
    const sightings = [
      { device_id: 3, mac: 'AA:00:00:00:00:01', port: 'ether1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'ether3' },
    ];
    expect(siblingLinkIds([{ ...link(10, 1, 2), neighbor_mac: null }], sightings).size).toBe(0);
    expect(siblingLinkIds([{ ...link(10, 1, 2), from_interface_mac: null }], sightings).size).toBe(0);
  });
});
