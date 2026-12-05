import type { ClientVpnInfo } from '../types';

const VPN_NAMES = new Map<string, string>([
  ['l2tp', 'L2TP'], ['sstp', 'SSTP'], ['ovpn', 'OpenVPN'], ['pptp', 'PPTP'], ['wireguard', 'WireGuard'], ['ipsec', 'IPsec'],
]);

/** How a VPN user's protocol is named on the Clients pages. */
export function vpnServiceLabel(service: ClientVpnInfo['service'] | string): string {
  return VPN_NAMES.get(service) ?? service;
}

/** A VPN user's client key (vpn- and 13 hex characters), which stands where a MAC would. */
export function isVpnKey(key: string | null | undefined): boolean {
  return /^vpn-[0-9a-f]{13}$/.test(key ?? '');
}
