/**
 * Fuzzing the choice of a client's ARP entry and the subnet check (#646):
 * both read a device's ARP table and address list, which can hold anything.
 * Neither may throw, and each MAC's pick is one of its own entries.
 */
import fc from 'fast-check';
import { pickArp, inSubnet } from '../clientEntryPick';
import { fuzz, FUZZ_TIMEOUT_MS } from '../../test/fuzz';

jest.setTimeout(FUZZ_TIMEOUT_MS);

const octet = fc.integer({ min: 0, max: 300 });
const ip = fc.oneof(fc.tuple(octet, octet, octet, octet).map((p) => p.join('.')), fc.string({ maxLength: 20 }));
const cidr = fc.oneof(fc.tuple(ip, fc.integer({ min: -2, max: 40 })).map(([a, n]) => `${a}/${n}`), ip, fc.string({ maxLength: 24 }));
const mac = fc.constantFrom('02:00:00:00:00:01', '02:00:00:00:00:02', 'AA:BB:CC:DD:EE:FF', '');
const iface = fc.constantFrom('VLAN10', 'VLAN12', 'ether5', '');
const status = fc.oneof(fc.constantFrom('reachable', 'stale', 'permanent', 'delay', 'probe', ''), fc.string({ maxLength: 10 }));

describe('client entry pick fuzz (#646)', () => {
  it('inSubnet never throws and answers true, false or null', () => {
    fc.assert(fc.property(ip, cidr, (a, c) => {
      expect([true, false, null]).toContain(inSubnet(a, c));
    }), fuzz());
  });

  it("pickArp picks one of each MAC's own entries", () => {
    const entry = fc.record({ 'mac-address': mac, address: ip, interface: iface, status });
    const subnet = fc.record({ address: cidr, interface: iface });
    fc.assert(fc.property(fc.array(entry, { maxLength: 12 }), fc.array(subnet, { maxLength: 4 }), (entries, subnets) => {
      const picks = pickArp(entries, subnets);
      for (const [m, p] of picks) {
        expect(entries.some((e) => e['mac-address'].toLowerCase() === m && e.address === p.address && e.interface === p.interface)).toBe(true);
      }
      const macs = new Set(entries.map((e) => e['mac-address'].toLowerCase()).filter(Boolean));
      expect(picks.size).toBe(macs.size);
    }), fuzz());
  });
});
