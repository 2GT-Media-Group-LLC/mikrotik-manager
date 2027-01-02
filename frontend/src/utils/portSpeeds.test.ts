import { describe, it, expect } from 'vitest';
import { speedOptions } from './portSpeeds';

const sfpPlus = '10M-baseT-half,10M-baseT-full,100M-baseT-half,100M-baseT-full,1G-baseT-half,1G-baseT-full,1G-baseX,2.5G-baseT,2.5G-baseX,5G-baseT,10G-baseT,10G-baseSR-LR,10G-baseCR';

describe('speeds a port can be set to', () => {
  it('offers every speed of the port, and marks those of the module in it', () => {
    const options = speedOptions({ supported: sfpPlus, 'sfp-supported': '1G-baseX,10G-baseSR-LR' });
    expect(options.map((o) => o.value)).toEqual(sfpPlus.split(','));
    expect(options.filter((o) => o.module).map((o) => o.value)).toEqual(['1G-baseX', '10G-baseSR-LR']);
  });

  it('marks none without a module, or with one that shares no speed', () => {
    expect(speedOptions({ supported: sfpPlus }).some((o) => o.module)).toBe(false);
    expect(speedOptions({ supported: '1G-baseX', 'sfp-supported': '25G-baseSR-LR' })).toEqual([{ value: '1G-baseX', label: '1 Gbps fiber (1G-baseX)' }]);
  });

  it('names the medium and half duplex', () => {
    expect(speedOptions({ supported: '100M-baseT-half,10G-baseCR,10G-baseSR-LR' }).map((o) => o.label)).toEqual([
      '100 Mbps copper, half duplex (100M-baseT-half)', '10 Gbps DAC (10G-baseCR)', '10 Gbps fiber (10G-baseSR-LR)',
    ]);
  });

  it('keeps the old names for a RouterOS that lists no modes', () => {
    expect(speedOptions({ rate: '1Gbps' })).toContainEqual({ value: '1Gbps', label: '1 Gbps' });
    expect(speedOptions({})).toContainEqual({ value: '2.5Gbps', label: '2.5 Gbps' });
  });
});
