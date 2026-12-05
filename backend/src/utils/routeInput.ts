import { isIPv6 } from 'net';

/**
 * Why a static route's destination or gateway can't be added, or null. Checked
 * before Change Guard runs, so Review changes flags it instead of the router
 * refusing it at apply (10.100.32.256/24, #505). The form checks the same.
 */
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function routeInputProblem(dstAddress: string, gateway: string): string | null {
  const dst = dstAddress.trim();
  const [ip, len, ...rest] = dst.split('/');
  if (rest.length || !IPV4.test(ip) || (len !== undefined && !(/^\d{1,2}$/.test(len) && Number(len) <= 32))) {
    return `${dst} is not a valid destination. Use an IPv4 network with a prefix length, such as 10.100.32.0/24, or 0.0.0.0/0 for the default route.`;
  }
  // A gateway is an address or an interface name; one that reads as an address must be one.
  const gw = gateway.trim().split('%')[0];
  if (/^[\d.]+$/.test(gw) && !IPV4.test(gw)) {
    return `${gateway.trim()} is not a valid gateway address.`;
  }
  return null;
}

/** An IPv6 address, in any of its spellings (Node's own check). */
const isV6 = (s: string) => isIPv6(s);

/**
 * The same for an IPv6 route (#565 parity): a prefix, and a gateway that is an
 * address or an interface. A link-local gateway (fe80::) names its interface,
 * fe80::1%ether1, since every interface has the same fe80::/64.
 */
export function ipv6RouteInputProblem(dstAddress: string, gateway: string): string | null {
  const dst = dstAddress.trim();
  const [ip, len, ...rest] = dst.split('/');
  if (rest.length || !isV6(ip) || (len !== undefined && !(/^\d{1,3}$/.test(len) && Number(len) <= 128))) {
    return `${dst} is not a valid destination. Use an IPv6 prefix, such as 2001:db8:10::/48, or ::/0 for the default route.`;
  }
  const gw = gateway.trim();
  if (!gw) return 'Enter a gateway: an IPv6 address or an interface.';
  const [addr, iface] = gw.split('%');
  if (addr.includes(':')) {
    if (!isV6(addr)) return `${gw} is not a valid IPv6 gateway address.`;
    if (/^fe[89ab]/i.test(addr) && !iface) return `${addr} is link-local, so name its interface too: ${addr}%ether1, say.`;
  }
  return null;
}
