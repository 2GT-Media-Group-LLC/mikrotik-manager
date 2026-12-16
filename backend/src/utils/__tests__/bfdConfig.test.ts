import { parseBfdConfig } from '../bfdConfig';

describe('parseBfdConfig (#629)', () => {
  it('takes interfaces, addresses, intervals and the multiplier', () => {
    expect(parseBfdConfig({ interfaces: 'ether1, vlan100', addresses: '10.0.0.0/30,2001:db8::/64', min_rx: '200ms', min_tx: '1s', multiplier: '5' }))
      .toEqual({ interfaces: 'ether1,vlan100', addresses: '10.0.0.0/30,2001:db8::/64', 'min-rx': '200ms', 'min-tx': '1s', multiplier: '5' });
  });

  it('reads a bare number as milliseconds and all as every interface', () => {
    expect(parseBfdConfig({ interfaces: 'all', min_rx: '300' })).toEqual({ interfaces: 'all', 'min-rx': '300ms' });
  });

  it('refuses what RouterOS would not take', () => {
    expect(parseBfdConfig({})).toHaveProperty('error');
    expect(parseBfdConfig({ interfaces: 'ether1;rm' })).toHaveProperty('error');
    expect(parseBfdConfig({ interfaces: 'ether1', addresses: 'nope' })).toHaveProperty('error');
    expect(parseBfdConfig({ interfaces: 'ether1', min_tx: '5ms' })).toHaveProperty('error');
    expect(parseBfdConfig({ interfaces: 'ether1', multiplier: '0' })).toHaveProperty('error');
  });
});
