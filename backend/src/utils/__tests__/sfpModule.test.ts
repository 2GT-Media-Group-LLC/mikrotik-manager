import { sfpConnector } from '../sfpModule';

describe('sfpConnector', () => {
  it('calls a module with BASE-T rates RJ45, whatever connector it reports', () => {
    expect(sfpConnector({ 'sfp-supported': '100M-baseT-full,1G-baseT-half,1G-baseT-full' })).toBe('RJ45');
    expect(sfpConnector({ 'sfp-supported': '10G-baseT', 'sfp-connector-type': 'LC' })).toBe('RJ45');
  });

  it('keeps the connector of the others, and ignores the rates of the port itself', () => {
    expect(sfpConnector({ supported: '1G-baseT-full,1G-baseX', 'sfp-supported': '1G-baseX', 'sfp-connector-type': 'LC' })).toBe('LC');
    expect(sfpConnector({ 'sfp-supported': '10G-baseCR', 'sfp-connector-type': 'copper-pigtail' })).toBe('copper-pigtail');
    expect(sfpConnector({ 'sfp-connector-type': 'RJ45' })).toBe('RJ45');
  });

  it('says nothing where the device says nothing', () => {
    expect(sfpConnector({ name: 'ether1' })).toBeNull();
    expect(sfpConnector(undefined)).toBeNull();
  });
});
