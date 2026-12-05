import { routeInputProblem, ipv6RouteInputProblem } from '../routeInput';

describe('routeInputProblem', () => {
  it('accepts networks, hosts and the default route', () => {
    expect(routeInputProblem('10.100.32.0/24', '192.168.1.1')).toBeNull();
    expect(routeInputProblem('0.0.0.0/0', '192.168.1.1')).toBeNull();
    expect(routeInputProblem('10.1.2.3', 'ether1')).toBeNull();
    expect(routeInputProblem(' 10.1.2.3/32 ', '10.0.0.1%ether2')).toBeNull();
    expect(routeInputProblem('10.0.0.0/8', 'wg-office')).toBeNull();
  });

  it('refuses a destination that is not an IPv4 address or prefix (#505)', () => {
    expect(routeInputProblem('10.100.32.256/24', '192.168.1.1')).toMatch(/10\.100\.32\.256\/24 is not a valid destination/);
    expect(routeInputProblem('10.100.32.0/33', '192.168.1.1')).not.toBeNull();
    expect(routeInputProblem('10.100.32/24', '192.168.1.1')).not.toBeNull();
    expect(routeInputProblem('10.0.0.0/8/8', '192.168.1.1')).not.toBeNull();
    expect(routeInputProblem('10.0.0.0/', '192.168.1.1')).not.toBeNull();
    expect(routeInputProblem('lan', '192.168.1.1')).not.toBeNull();
  });

  it('refuses a gateway that reads as an address but is not one', () => {
    expect(routeInputProblem('0.0.0.0/0', '192.168.1.256')).toMatch(/192\.168\.1\.256 is not a valid gateway/);
    expect(routeInputProblem('0.0.0.0/0', '192.168.1')).not.toBeNull();
    expect(routeInputProblem('0.0.0.0/0', '10.0.0.300%ether1')).not.toBeNull();
  });
});

describe('ipv6RouteInputProblem (#565 parity)', () => {
  it('takes prefixes and addresses or interfaces as gateways', () => {
    expect(ipv6RouteInputProblem('::/0', '2001:db8::1')).toBeNull();
    expect(ipv6RouteInputProblem('2001:db8:10::/48', 'ether1')).toBeNull();
    expect(ipv6RouteInputProblem('2001:db8:10::/48', 'fe80::1%ether1')).toBeNull();
    expect(ipv6RouteInputProblem('2001:db8::5', 'wg-users')).toBeNull();
  });
  it('refuses what RouterOS would', () => {
    expect(ipv6RouteInputProblem('10.0.0.0/8', 'ether1')).toMatch(/IPv6 prefix/);
    expect(ipv6RouteInputProblem('2001:db8::/129', 'ether1')).toMatch(/not a valid destination/);
    expect(ipv6RouteInputProblem('::/0', '2001:db8::zz')).toMatch(/not a valid IPv6 gateway/);
    expect(ipv6RouteInputProblem('::/0', 'fe80::1')).toMatch(/link-local, so name its interface/);
    expect(ipv6RouteInputProblem('::/0', '')).toMatch(/Enter a gateway/);
  });
});
