import { describe, it, expect } from 'vitest';
import { limitDeviceFor } from './clientLimit';

const hop = (device_id: number, device_type: string, extra = {}) => ({
  device_id, name: `d${device_id}`, device_type, ip: null, managed: true, from_port: null, port: null, how: 'stp' as const, ...extra,
});
const devices: Parameters<typeof limitDeviceFor>[1] = [
  { id: 2, device_type: 'wireless_ap', site_id: 1, status: 'online' },
  { id: 7, device_type: 'switch', site_id: 1, status: 'online' },
  { id: 9, device_type: 'router', site_id: 1, status: 'online' },
  { id: 20, device_type: 'router', site_id: 2, status: 'online' },
];

describe('limitDeviceFor', () => {
  it('puts the limit on the router the client goes through, not its access point', () => {
    expect(limitDeviceFor({ device_id: 2, device_type: 'wireless_ap', path: [hop(7, 'switch'), hop(9, 'router')] }, devices)).toBe(9);
  });
  it('keeps a client seen on a router there', () => {
    expect(limitDeviceFor({ device_id: 9, device_type: 'router', path: [] }, devices)).toBe(9);
  });
  it("falls back to a router in the client's site, never another site's", () => {
    expect(limitDeviceFor({ device_id: 7, device_type: 'switch', path: [hop(7, 'switch')] }, devices)).toBe(9);
    expect(limitDeviceFor({ device_id: 7, device_type: 'switch', path: [] }, devices.filter((d) => d.id !== 9))).toBeNull();
  });
  it('skips a router in a site you can\'t see', () => {
    expect(limitDeviceFor({ device_id: 2, device_type: 'wireless_ap', path: [hop(20, 'router', { other_site: true })] }, devices)).toBe(9);
  });
});
