import { isVpnKey, vpnClientsFrom, vpnKey, type WireguardPeerRow } from '../vpnClients';
import { normalizeMac } from '../fit';

const wg = (over: Partial<WireguardPeerRow>): WireguardPeerRow => ({
  peer_id: '*1', interface: 'wg-users', name: 'rich-phone', public_key: 'AbCdEfGh1234', endpoint: '203.0.113.9:51820',
  allowed_address: '10.66.0.2/32', last_handshake_sec: 40, disabled: false, interface_disabled: false, ...over,
});

describe('vpnClientsFrom (Discussion #486)', () => {
  it('takes L2TP, SSTP, OpenVPN, PPTP and PPPoE users', () => {
    const rows = vpnClientsFrom({ pppActive: [
      { name: 'anna', service: 'l2tp', address: '10.9.0.10', 'caller-id': '198.51.100.7', uptime: '1h2m', encoding: 'cbc(aes) + hmac(sha1)' },
      { name: 'bob', service: 'sstp', address: '10.9.0.11', 'caller-id': '198.51.100.8', uptime: '5m' },
      { name: 'sub-12', service: 'pppoe', address: '100.64.0.12', 'caller-id': 'AA:BB:CC:00:00:12' },
    ] });
    expect(rows.map((r) => [r.user, r.service, r.address, r.remote])).toEqual([
      ['anna', 'l2tp', '10.9.0.10', '198.51.100.7'],
      ['bob', 'sstp', '10.9.0.11', '198.51.100.8'],
      // A PPPoE subscriber (Discussion #507): its caller-id is the CPE's MAC.
      ['sub-12', 'pppoe', '100.64.0.12', 'AA:BB:CC:00:00:12'],
    ]);
    // Shown on the router's own dynamic interface for the session.
    expect(rows[2].iface).toBe('<pppoe-sub-12>');
    expect(rows[0].detail).toBe('cbc(aes) + hmac(sha1)');
  });

  it('says when a session started and when a peer last handshook, not a count that goes stale', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const [ppp] = vpnClientsFrom({ pppActive: [{ name: 'anna', service: 'l2tp', uptime: '1h2m' }] }, now);
    expect(ppp.since).toBe('2026-12-05T10:58:00.000Z');
    const [peer] = vpnClientsFrom({ wgPeers: [wg({ last_handshake_sec: 40 })] }, now);
    expect(peer.handshakeAt).toBe('2026-12-05T11:59:20.000Z');
  });

  it('keys a user the same whatever the protocol, and never like a MAC', () => {
    const l2tp = vpnClientsFrom({ pppActive: [{ name: 'anna', service: 'l2tp' }] })[0];
    const sstp = vpnClientsFrom({ pppActive: [{ name: 'anna', service: 'sstp' }] })[0];
    expect(l2tp.key).toBe(sstp.key);
    expect(l2tp.key).toHaveLength(17);
    expect(isVpnKey(l2tp.key)).toBe(true);
    expect(normalizeMac(l2tp.key)).toBeNull();
    // 13 hex digits: Wake-on-LAN's "12 hex digits" check can't pass either.
    expect(l2tp.key.replace(/[^0-9a-f]/g, '')).not.toHaveLength(12);
    expect(vpnKey('ppp', 'anna')).not.toBe(vpnKey('wireguard', 'anna'));
    expect(isVpnKey('aa:bb:cc:dd:ee:ff')).toBe(false);
  });

  it('takes IPsec road warriors given an address, not site-to-site peers', () => {
    const rows = vpnClientsFrom({ ipsecActive: [
      { id: 'carol@example.com', 'remote-address': '198.51.100.20', 'dynamic-address': '10.10.0.5', state: 'established', uptime: '20m' },
      { id: 'branch', 'remote-address': '198.51.100.30', state: 'established' },
    ] });
    expect(rows).toEqual([expect.objectContaining({ user: 'carol@example.com', service: 'ipsec', address: '10.10.0.5', remote: '198.51.100.20' })]);
  });

  it('takes WireGuard peers on single host addresses that handshook lately', () => {
    const rows = vpnClientsFrom({ wgPeers: [
      wg({}),
      wg({ peer_id: '*2', public_key: 'site', name: 'branch', allowed_address: '10.66.0.3/32,192.168.50.0/24' }),
      wg({ peer_id: '*3', public_key: 'idle', name: 'laptop', last_handshake_sec: 900 }),
      wg({ peer_id: '*4', public_key: 'never', name: 'tablet', last_handshake_sec: null }),
      wg({ peer_id: '*5', public_key: 'off', name: 'old', disabled: true }),
      wg({ peer_id: '*6', public_key: 'dual', name: 'dual', allowed_address: 'fd00::6/128,10.66.0.6/32', endpoint: '[2001:db8::9]:51820' }),
    ] });
    expect(rows.map((r) => [r.user, r.address, r.remote])).toEqual([
      ['rich-phone', '10.66.0.2', '203.0.113.9'],
      ['dual', '10.66.0.6', '2001:db8::9'],
    ]);
    expect(rows[0].iface).toBe('wg-users');
  });

  it('one row for a user with two sessions', () => {
    const rows = vpnClientsFrom({ pppActive: [
      { name: 'anna', service: 'l2tp', address: '10.9.0.10' },
      { name: 'anna', service: 'sstp', address: '10.9.0.20' },
    ] });
    expect(rows).toHaveLength(1);
    expect(rows[0].address).toBe('10.9.0.10');
  });
});
