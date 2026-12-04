import { siblingLinkIds } from '../topologySiblings';

// Chillwifi-dev's site: a router (1) and an AP (2), both on hEX switch 3
// (ether1 and ether3), hear each other's LLDP over management VLAN 99.
const macsOf = new Map([
  [1, new Set(['AA:00:00:00:00:01'])],
  [2, new Set(['AA:00:00:00:00:02'])],
]);
const link = (id: number, from: number, to: number, type: string | null = 'vlan') =>
  ({ id, from_device_id: from, to_device_id: to, from_interface_type: type });

describe('siblingLinkIds (Discussion #85)', () => {
  it('drops a VLAN link when a switch sees the two on different ports', () => {
    const sightings = [
      { device_id: 3, mac: 'aa:00:00:00:00:01', port: 'ether1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'ether3' },
    ];
    expect([...siblingLinkIds([link(10, 1, 2), link(11, 2, 1)], macsOf, sightings)]).toEqual([10, 11]);
  });

  it('keeps it when the switch sees both on one port (they are behind it, possibly cabled)', () => {
    const sightings = [
      { device_id: 3, mac: 'AA:00:00:00:00:01', port: 'sfp1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'sfp1' },
    ];
    expect(siblingLinkIds([link(10, 1, 2)], macsOf, sightings).size).toBe(0);
  });

  it('keeps a link on a physical port: that is a cable', () => {
    const sightings = [
      { device_id: 3, mac: 'AA:00:00:00:00:01', port: 'ether1' },
      { device_id: 3, mac: 'AA:00:00:00:00:02', port: 'ether3' },
    ];
    expect(siblingLinkIds([link(10, 1, 2, 'ether')], macsOf, sightings).size).toBe(0);
  });

  it("ignores either end's own MAC table, and links with no switch evidence", () => {
    const sightings = [
      { device_id: 1, mac: 'AA:00:00:00:00:02', port: 'vlan_mgmt99' },
      { device_id: 2, mac: 'AA:00:00:00:00:01', port: 'mgmt_vlan99' },
    ];
    expect(siblingLinkIds([link(10, 1, 2)], macsOf, sightings).size).toBe(0);
    expect(siblingLinkIds([link(10, 1, 2)], macsOf, []).size).toBe(0);
  });
});
