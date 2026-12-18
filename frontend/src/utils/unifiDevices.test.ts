import { describe, it, expect } from 'vitest';
import { filterUnifi, stateLabel, speedLabel, rateLabel, securityLabel, mergedSnmpIds } from './unifiDevices';
import type { UnifiDeviceView } from '../services/api';

const dev = (over: Partial<UnifiDeviceView>): UnifiDeviceView => ({
  id: 1, console_id: 1, console_name: 'Console', site_id: 1, site_name: 'HQ', unifi_id: 'u1', mac: null, ip: null,
  name: 'Device', model: null, role: 'switch', state: 'ONLINE', online: true, quiet: false, firmware: null,
  firmware_updatable: false, uplink_unifi_id: null, ports: [], radios: [], lags: [], stats: null, clients: 0,
  seen_at: '', online_changed_at: null, snmp_source_id: null, ...over,
});

const f = { type: null, search: '', status: 'all' as const, mikrotikOnly: false };

describe('filterUnifi', () => {
  const list = [
    dev({ id: 1, name: 'Hall AP', role: 'ap', model: 'U7 Pro XG' }),
    dev({ id: 2, name: 'Edge', role: 'gateway', online: false, state: 'OFFLINE' }),
    dev({ id: 3, name: 'Core', role: 'switch', firmware_updatable: true }),
    dev({ id: 4, name: 'UPS', role: 'other' }),
  ];
  it('puts each role in its collection; other only under All Devices', () => {
    expect(filterUnifi(list, { ...f, type: 'AP' }).map((d) => d.id)).toEqual([1]);
    expect(filterUnifi(list, { ...f, type: 'GW' }).map((d) => d.id)).toEqual([2]);
    expect(filterUnifi(list, { ...f, type: 'SW' }).map((d) => d.id)).toEqual([3]);
    expect(filterUnifi(list, f).map((d) => d.name)).toEqual(['Core', 'Edge', 'Hall AP', 'UPS']);
  });
  it('filters by status, updates, search, and MikroTik-only filters', () => {
    expect(filterUnifi(list, { ...f, status: 'offline' }).map((d) => d.id)).toEqual([2]);
    expect(filterUnifi(list, { ...f, status: 'updates' }).map((d) => d.id)).toEqual([3]);
    expect(filterUnifi(list, { ...f, search: 'u7' }).map((d) => d.id)).toEqual([1]);
    expect(filterUnifi(list, { ...f, mikrotikOnly: true })).toEqual([]);
  });
});

describe('labels', () => {
  it('reads the console words', () => {
    expect(stateLabel('CONNECTION_INTERRUPTED')).toBe('Connection interrupted');
    expect(speedLabel(2500)).toBe('2.5 Gb/s');
    expect(speedLabel(100)).toBe('100 Mb/s');
    expect(speedLabel(null)).toBe('—');
    expect(rateLabel(21_367_360)).toBe('21.4 Mb/s');
    expect(securityLabel('WPA2_WPA3_PERSONAL')).toBe('WPA2/WPA3 Personal');
    expect(securityLabel('OPEN')).toBe('Open');
  });
  it('lists the SNMP devices that are UniFi devices', () => {
    expect([...mergedSnmpIds([dev({ snmp_source_id: 5 }), dev({})])]).toEqual([5]);
  });
});
