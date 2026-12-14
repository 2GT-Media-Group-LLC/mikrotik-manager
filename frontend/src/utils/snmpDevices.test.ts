import { describe, it, expect } from 'vitest';
import type { GatewayView } from '../services/api';
import { filterSnmp, snmpStatus, ROLE_TYPE, readsArp } from './snmpDevices';

const dev = (id: number, role: GatewayView['role'], over: Partial<GatewayView> = {}): GatewayView => ({
  id, name: `dev${id}`, address: `10.0.0.${id}`, enabled: true, role, sites: [{ id: 1, name: 'HQ' }], source_ids: [id],
  last_run_at: '2026-12-14T10:00:00Z', last_error: null, read_at: null, status: null, ...over,
});
const list = [dev(1, 'gateway'), dev(2, 'ap'), dev(3, 'switch'), dev(4, 'other'), dev(5, 'ap', { last_error: 'timeout' })];
const f = { type: null, search: '', status: 'all' as const, mikrotikOnly: false };

describe('SNMP devices in the Devices collections (#607)', () => {
  it('puts each role in its collection, and every one under All Devices', () => {
    expect(filterSnmp(list, f).map((g) => g.id)).toEqual([1, 2, 3, 4, 5]);
    expect(filterSnmp(list, { ...f, type: 'GW' }).map((g) => g.id)).toEqual([1]);
    expect(filterSnmp(list, { ...f, type: 'AP' }).map((g) => g.id)).toEqual([2, 5]);
    expect(filterSnmp(list, { ...f, type: 'SW' }).map((g) => g.id)).toEqual([3]);
    expect(filterSnmp(list, { ...f, type: 'RTR' })).toEqual([]);
    expect(ROLE_TYPE.other).toBeNull();
  });

  it('follows the search and status filters, and leaves the group out for MikroTik-only filters', () => {
    expect(filterSnmp(list, { ...f, search: '10.0.0.3' }).map((g) => g.id)).toEqual([3]);
    expect(filterSnmp(list, { ...f, search: 'hq' })).toHaveLength(5);
    expect(filterSnmp(list, { ...f, status: 'offline' }).map((g) => g.id)).toEqual([5]);
    expect(filterSnmp(list, { ...f, status: 'online' })).toHaveLength(4);
    expect(filterSnmp(list, { ...f, status: 'updates' })).toEqual([]);
    expect(filterSnmp(list, { ...f, mikrotikOnly: true })).toEqual([]);
  });

  it('tells answering, failing, off and not yet read apart', () => {
    expect(snmpStatus(dev(1, 'ap'))).toBe('online');
    expect(snmpStatus(dev(1, 'ap', { last_error: 'x' }))).toBe('offline');
    expect(snmpStatus(dev(1, 'ap', { enabled: false, last_error: 'x' }))).toBe('paused');
    expect(snmpStatus(dev(1, 'ap', { last_run_at: null }))).toBe('unknown');
  });

  it('reads ARP from gateways and switches only; an older source is a gateway', () => {
    expect(['gateway', 'switch', 'ap', 'other', undefined].map((r) => readsArp(r as GatewayView['role']))).toEqual([true, true, false, false, true]);
  });
});
