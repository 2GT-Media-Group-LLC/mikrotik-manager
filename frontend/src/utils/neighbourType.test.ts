import { describe, it, expect } from 'vitest';
import { capsLabel, neighbourType, isNetworkGear } from './neighbourType';

describe('capsLabel', () => {
  it('reads RouterOS "station-only" as a computer, whatever else it claims', () => {
    expect(capsLabel('station-only')).toBe('Computer');
    // A UPS card and two PCs on the lab claimed all of these at once.
    expect(capsLabel('bridge,wlan-ap,router,docsis-cable-device,station-only')).toBe('Computer');
    expect(capsLabel('bridge,wlan-ap')).toBe('AP');
  });
});

describe('neighbourType', () => {
  it('calls a Mac a computer, though it advertises bridge and wlan-ap', () => {
    expect(neighbourType('bridge,wlan-ap', 'Darwin')).toBe('Computer');
    expect(neighbourType('bridge', 'Windows 11')).toBe('Computer');
    expect(neighbourType('bridge,wlan-ap,router', 'UAP-HD-IW,')).toBe('AP');
  });
});

describe('isNetworkGear', () => {
  // Every kind of neighbour discovery found on the lab, 2026-12-06.
  it.each([
    ['', 'MikroTik', true],                                          // MNDP: no capabilities
    ['bridge,router', 'MikroTik', true],
    ['bridge,router', 'USW-Pro-Aggregation,', true],
    ['bridge,wlan-ap,router', 'UAP-HD-IW,', true],
    ['bridge,wlan-ap,router,docsis-cable-device,station-only', '', false],
    ['station-only', 'Linux', false],
    ['station-only', 'Integrated', false],                           // a VxRail node
    ['bridge,wlan-ap', 'Darwin', false],                             // a MacBook
    ['bridge,wlan-ap,docsis-cable-device,station-only', 'UPS23', false],
    ['telephone,docsis-cable-device', '', false],
    ['', '', false],                                                 // no name, no capabilities
    ['docsis-cable-device', '', true],                               // a cable modem
    ['repeater', '', true],
  ])('caps %j, platform %j → %s', (caps, platform, gear) => {
    expect(isNetworkGear({ caps, platform })).toBe(gear);
  });

  it('follows a type given by hand', () => {
    expect(isNetworkGear({ caps: 'station-only', platform: 'Linux' }, 'firewall')).toBe(true);
    expect(isNetworkGear({ caps: 'bridge,router', platform: '' }, 'server')).toBe(false);
  });

  it('knows an AP by its description when it only says bridge', () => {
    expect(isNetworkGear({ caps: 'bridge', platform: 'Cisco', description: 'Cisco AP Software, C9120AXI' })).toBe(true);
  });
});
