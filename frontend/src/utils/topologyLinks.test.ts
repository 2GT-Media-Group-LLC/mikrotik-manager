import { describe, expect, it } from 'vitest';
import type { TopologyLink } from '../types';
import { inLinksTable, neighborLabel } from './topologyLinks';

const link = (l: Partial<TopologyLink>): TopologyLink => ({ id: 1, from_interface: 'ether4', link_type: 'lldp', discovered_at: '', ...l });

describe('the Discovered Links table (#750)', () => {
  it('leaves out a computer nothing is known about, and links drawn by hand', () => {
    expect(inLinksTable(link({ host: null }))).toBe(false);
    expect(inLinksTable(link({ link_type: 'manual' }))).toBe(false);
    expect(inLinksTable(link({}))).toBe(true);
    expect(inLinksTable(link({ host: { name: null, address: '192.0.2.9', computer: true } }))).toBe(true);
  });

  it('names the far end', () => {
    expect(neighborLabel(link({ to_device_name: 'switch', neighbor_identity: 'sw' }))).toBe('switch');
    expect(neighborLabel(link({ neighbor_identity: 'sw' }))).toBe('sw');
    expect(neighborLabel(link({ host: { name: 'laptop', address: null, computer: true } }))).toBe('laptop');
    expect(neighborLabel(link({ host: { name: null, address: '192.0.2.9', computer: true } }))).toBe('Computer');
    expect(neighborLabel(link({ host: { name: null, address: null, computer: false } }))).toBe('—');
    expect(neighborLabel(link({}))).toBe('—');
  });
});
