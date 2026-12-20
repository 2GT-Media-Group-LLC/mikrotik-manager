import { describe, it, expect } from 'vitest';
import { isRealClient, trafficClientLabel } from './trafficClients';

describe('traffic pseudo-clients', () => {
  it('labels the buckets, multicast included (#664), and names real clients', () => {
    expect(trafficClientLabel({ mac: 'multicast' })).toBe('Multicast');
    expect(trafficClientLabel({ mac: 'unknown' })).toBe('Unattributed (local)');
    expect(trafficClientLabel({ mac: 'other' })).toBe('Other clients');
    expect(trafficClientLabel({ mac: 'aa:bb:cc:00:00:01', hostname: 'tv' })).toBe('tv');
    expect(isRealClient('multicast')).toBe(false);
    expect(isRealClient('aa:bb:cc:00:00:01')).toBe(true);
  });
});
