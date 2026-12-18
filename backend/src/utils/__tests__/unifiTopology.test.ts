import { placeUnifi, unifiNodeId, type UnifiMapDevice } from '../unifiTopology';

const dev = (id: number, over: Partial<UnifiMapDevice> = {}): UnifiMapDevice => ({
  id, unifiId: `u${id}`, consoleId: 1, name: `D${id}`, role: 'switch', online: true, mac: null, ip: null, uplinkUnifiId: null, ...over,
});

describe('placeUnifi', () => {
  it('takes the neighbour heard by MAC, then by address, else a node of its own', () => {
    const gw = dev(1, { role: 'gateway', mac: 'AA:BB:CC:00:00:01', ip: '192.0.2.1' });
    const sw = dev(2, { ip: '192.0.2.2', uplinkUnifiId: 'u1' });
    const ap = dev(3, { role: 'ap', uplinkUnifiId: 'u2' });
    const r = placeUnifi([gw, sw, ap], [
      { id: 'ext-a', address: '', mac: 'aa:bb:cc:00:00:01' },
      { id: 'ext-b', address: '192.0.2.2', mac: '' },
    ], new Set());
    expect([...r.placed.entries()].map(([k, v]) => [k, v.id])).toEqual([['ext-a', 1], ['ext-b', 2]]);
    expect(r.own.map((d) => d.id)).toEqual([3]);
    expect(r.links).toEqual([
      { source: 'ext-a', target: 'ext-b' },
      { source: 'ext-b', target: unifiNodeId(3) },
    ]);
  });

  it('finds an SNMP device by any address SNMP reads off it', () => {
    const r = placeUnifi([dev(1, { role: 'gateway', ip: '203.0.113.7' })],
      [{ id: 'ext-snmp2', address: '192.0.2.1', mac: '', addresses: ['192.0.2.1', '203.0.113.7'] }], new Set());
    expect([...r.placed.keys()]).toEqual(['ext-snmp2']);
  });

  it('leaves a managed MikroTik address alone and uses each neighbour once', () => {
    const r = placeUnifi([dev(1, { ip: '192.0.2.9' }), dev(2, { ip: '192.0.2.5' }), dev(3, { ip: '192.0.2.5' })],
      [{ id: 'ext-x', address: '192.0.2.5', mac: '' }], new Set(['192.0.2.9']));
    expect([...r.placed.values()].map((d) => d.id)).toEqual([2]);
    expect(r.own.map((d) => d.id)).toEqual([3]);
  });

  it('skips an uplink already drawn by discovery, one to a device not on the map, and one between consoles', () => {
    const a = dev(1, { mac: 'aa:bb:cc:00:00:01' });
    const b = dev(2, { mac: 'aa:bb:cc:00:00:02', uplinkUnifiId: 'u1' });
    const c = dev(3, { uplinkUnifiId: 'u99' });
    const d = dev(4, { consoleId: 2, uplinkUnifiId: 'u1' });
    const r = placeUnifi([a, b, c, d], [
      { id: 'ext-1', address: '', mac: 'aa:bb:cc:00:00:01' },
      { id: 'ext-2', address: '', mac: 'aa:bb:cc:00:00:02' },
    ], new Set(), new Set(['ext-1|ext-2']));
    expect(r.links).toEqual([]);
  });
});
