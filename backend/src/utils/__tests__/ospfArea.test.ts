import { parseOspfArea, parseOspfRange, areaParams, areaUnset, rangeParams, areaIdOf } from '../ospfArea';
import { isPreviewableRoute } from '../changePreview';

describe('OSPF areas and ranges (#606)', () => {
  it('reads an area ID dotted or as a number', () => {
    expect(areaIdOf('0.0.0.1')).toBe('0.0.0.1');
    expect(areaIdOf('1')).toBe('0.0.0.1');
    expect(areaIdOf(256)).toBe('0.0.1.0');
    expect(areaIdOf('4294967296')).toBeNull();
    expect(areaIdOf('1.2.3')).toBeNull();
  });

  it('checks an area before it reaches the router', () => {
    expect(parseOspfArea({ name: '', area_id: '1' })).toEqual({ error: expect.stringMatching(/Name/) });
    expect(parseOspfArea({ name: 'a', area_id: 'x' })).toEqual({ error: expect.stringMatching(/Area ID/) });
    expect(parseOspfArea({ name: 'bb', area_id: '0.0.0.0', type: 'stub' })).toEqual({ error: expect.stringMatching(/backbone/) });
    expect(parseOspfArea({ name: 'a', area_id: '1', no_summaries: true })).toEqual({ error: expect.stringMatching(/stub or NSSA/) });
    expect(parseOspfArea({ name: 'a', area_id: '1', type: 'weird' })).toEqual({ error: expect.stringMatching(/Type/) });
    expect(parseOspfArea({ name: 'a', area_id: '1', type: 'stub', default_cost: '-1' })).toEqual({ error: expect.stringMatching(/Default cost/) });
    expect(parseOspfArea({ name: 'a', area_id: '1', comment: 'two\nlines' })).toEqual({ error: expect.stringMatching(/one line/) });
  });

  it('writes a totally stubby area as RouterOS 7 takes it, and clears what was left empty on edit', () => {
    const a = parseOspfArea({ name: 'branch', area_id: '10', instance: 'default-v2', type: 'stub', default_cost: '5', no_summaries: 'yes' });
    if ('error' in a) throw new Error(a.error);
    expect(areaParams(a, false)).toEqual({ name: 'branch', 'area-id': '0.0.0.10', instance: 'default-v2', type: 'stub', 'no-summaries': 'yes', 'default-cost': '5' });
    expect(areaUnset(a)).toEqual([]);
    const plain = parseOspfArea({ name: 'branch', area: '0.0.0.10', default_cost: '5' });
    if ('error' in plain) throw new Error(plain.error);
    // A normal area has no default cost or summaries setting to keep.
    expect(areaParams(plain, true)).toEqual({ name: 'branch', 'area-id': '0.0.0.10', type: 'default', comment: '' });
    // A stub with summaries: the flag is unset, never sent as no (RouterOS 7.25 keeps it on).
    const stub = parseOspfArea({ name: 'b', area_id: '1', type: 'stub' });
    if ('error' in stub) throw new Error(stub.error);
    expect(areaParams(stub, true)['no-summaries']).toBeUndefined();
    expect(areaUnset(stub)).toEqual(['default-cost', 'no-summaries']);
    expect(areaUnset(plain)).toEqual(['default-cost', 'no-summaries']);
  });

  it('checks a range and names the network when host bits are set', () => {
    expect(parseOspfRange({ area: '', prefix: '10.0.0.0/8' })).toEqual({ error: 'Choose the area' });
    expect(parseOspfRange({ area: 'a', prefix: '10.0.0.0' })).toEqual({ error: expect.stringMatching(/IPv4 network/) });
    expect(parseOspfRange({ area: 'a', prefix: '10.1.2.3/16' })).toEqual({ error: expect.stringMatching(/10\.1\.0\.0\/16/) });
    expect(parseOspfRange({ area: 'a', prefix: '10.1.0.0/33' })).toEqual({ error: expect.stringMatching(/IPv4 network/) });
    const r = parseOspfRange({ area: 'branch', prefix: '10.1.0.0/16', advertise: 'no', cost: '20', comment: 'site B' });
    if ('error' in r) throw new Error(r.error);
    expect(rangeParams(r, false)).toEqual({ area: 'branch', prefix: '10.1.0.0/16', advertise: 'no', cost: '20', comment: 'site B' });
    const d = parseOspfRange({ area: 'branch', prefix: '0.0.0.0/0' });
    if ('error' in d) throw new Error(d.error);
    expect(rangeParams(d, true)).toEqual({ area: 'branch', prefix: '0.0.0.0/0', advertise: 'yes', comment: '' });
  });

  it('can be reviewed before it is applied', () => {
    expect(isPreviewableRoute('PUT', '/api/devices/7/routing/ospf/area/*1')).toBe(true);
    expect(isPreviewableRoute('POST', '/api/devices/7/routing/ospf/area-range')).toBe(true);
    expect(isPreviewableRoute('PUT', '/api/devices/7/routing/ospf/area-range/*2')).toBe(true);
    expect(isPreviewableRoute('DELETE', '/api/devices/7/routing/ospf/area-range/*2')).toBe(true);
  });
});
