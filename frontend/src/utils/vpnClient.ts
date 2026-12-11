import type { ClientVpnInfo } from '../types';

const VPN_NAMES = new Map<string, string>([
  ['l2tp', 'L2TP'], ['sstp', 'SSTP'], ['ovpn', 'OpenVPN'], ['pptp', 'PPTP'], ['pppoe', 'PPPoE'], ['wireguard', 'WireGuard'], ['ipsec', 'IPsec'],
]);

/** "PPPoE subscriber" or "VPN user": what a client from the router's sessions is (Discussion #507). */
export function sessionClientKind(service: string | null | undefined): string {
  return service === 'pppoe' ? 'PPPoE subscriber' : 'VPN user';
}

/** How a VPN user's protocol is named on the Clients pages. */
export function vpnServiceLabel(service: ClientVpnInfo['service'] | string): string {
  return VPN_NAMES.get(service) ?? service;
}

/** A VPN user's client key (vpn- and 13 hex characters), which stands where a MAC would. */
export function isVpnKey(key: string | null | undefined): boolean {
  return /^vpn-[0-9a-f]{13}$/.test(key ?? '');
}
