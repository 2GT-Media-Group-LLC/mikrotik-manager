import { guestSubnetError } from '../guestSubnet';

describe('guestSubnetError', () => {
  it.each([['10.5.50.1/24', '10.5.50.10-10.5.50.254'], ['172.16.0.1/20', '172.16.4.0-172.16.15.254'], ['192.0.2.1/30', '192.0.2.2-192.0.2.2'], ['10.0.0.254/24', '10.0.0.10-10.0.0.200']])(
    'accepts %s with %s', (g, p) => expect(guestSubnetError(g, p)).toBeNull());

  it.each([
    ['10.5.50.300/24', '10.5.50.10-10.5.50.254', 'gatewayCidr'], ['10.5.50.1', '10.5.50.10-10.5.50.254', 'gatewayCidr'], ['10.5.50.1/33', '10.5.50.10-10.5.50.254', 'gatewayCidr'],
    ['10.5.50.1/24', '10.5.50.10-10.5.50.300', 'poolRange'], ['10.5.50.1/24', '10.5.50.10', 'poolRange'], ['10.5.50.1/24', '10.5.51.10-10.5.51.20', 'poolRange'],
    ['10.5.50.1/24', '10.5.50.200-10.5.50.100', 'poolRange'], ['10.5.50.1/24', '10.5.50.10-10.5.50.255', 'poolRange'],
  ])('refuses %s with %s', (g, p, field) => expect(guestSubnetError(g, p)?.field).toBe(field));
});
