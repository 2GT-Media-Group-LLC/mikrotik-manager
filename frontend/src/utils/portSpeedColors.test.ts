import { describe, it, expect } from 'vitest';
import { speedBand, speedLegend, speedTitle } from './portSpeedColors';

const up = (link_rate: string | null) => ({ running: true, link_rate });

describe('port colors by speed', () => {
  it('puts each rate RouterOS reports in its band', () => {
    const labels = ['10Mbps', '100Mbps', '1Gbps', '2.5Gbps', '5Gbps', '10Gbps', '25Gbps', '40Gbps', '100Gbps', '400Gbps']
      .map((r) => speedBand(up(r))?.label);
    expect(labels).toEqual(['10M/100M', '10M/100M', '1G', '2.5G/5G', '2.5G/5G', '10G', '25G', '40G+', '40G+', '40G+']);
  });

  it('has no band without a link, even when an old rate is still stored', () => {
    expect(speedBand({ running: false, link_rate: '1Gbps' })).toBeNull();
    expect(speedBand({ running: true, disabled: true, link_rate: '1Gbps' })).toBeNull();
    expect(speedBand(up(null))).toBeNull();
    expect(speedBand(up('unknown'))).toBeNull();
  });

  it('lists only the speeds in use, slowest first', () => {
    const legend = speedLegend([up('10Gbps'), up('1Gbps'), up('10Gbps'), { running: false, link_rate: '25Gbps' }]);
    expect(legend.map((b) => [b.label, b.count])).toEqual([['1G', 1], ['10G', 2]]);
  });

  it('says what the strip shows', () => {
    expect(speedTitle(up('2.5Gbps'))).toBe('Linked at 2.5Gbps');
    expect(speedTitle(up(null))).toBe('No speed reported');
    expect(speedTitle({ running: false, link_rate: '1Gbps' })).toBe('No link');
    expect(speedTitle({ running: false, disabled: true })).toBe('Disabled');
  });
});
