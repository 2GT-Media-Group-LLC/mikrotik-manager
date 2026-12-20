/**
 * Remote sites (#567): what the manager reads from the hub. Its peer for a
 * site is found by public key and is only the manager's while it is exactly
 * what was added; the hub's SSH forwarding is turned on without turning off
 * remote forwarding.
 */
jest.mock('../../config/database');
import {
  forwardingChange, hubInterfaces, type HubState, hubTaken, interfaceAddresses, isWireguardKey, matchPeer, newJumpHostSite, parseEndpoint,
  parseSiteName, peerComment, privateEndpoint, siteStatus,
} from '../remoteSites';

const KEY = 'ZTg4WEhwZXFTKzAyTGFNYmE4Qkk2Sk9EMzk5bnh2Vk4=';
const row = { id: 7, wg_interface: 'wg-sites', tunnel_address: '10.255.0.3/24', public_key: KEY };
const ours = { '.id': '*9', interface: 'wg-sites', 'public-key': KEY, 'allowed-address': '10.255.0.3/32', comment: 'mtm-remote-site:7' };

describe('matchPeer', () => {
  it('finds the peer by public key, and holds it to what was added', () => {
    expect(peerComment(7)).toBe('mtm-remote-site:7');
    expect(matchPeer(row, [{ ...ours, 'public-key': 'x' }])).toEqual({ state: 'missing' });
    expect(matchPeer(row, [ours])).toEqual({ state: 'ok', peer: ours });
    expect(matchPeer(row, [{ ...ours, interface: 'wg-other' }])).toMatchObject({
      state: 'changed', reason: "The peer with this site's key is now on wg-other, not wg-sites.",
    });
    expect(matchPeer(row, [{ ...ours, 'allowed-address': '10.255.0.3/32,192.168.88.0/24' }])).toMatchObject({
      state: 'changed', reason: "The peer's allowed addresses are now 10.255.0.3/32, 192.168.88.0/24, not 10.255.0.3/32.",
    });
    expect(matchPeer(row, [{ ...ours, comment: undefined as unknown as string }])).toMatchObject({
      state: 'changed', reason: 'The peer\'s comment is now "", not "mtm-remote-site:7".',
    });
  });
});

describe('siteStatus', () => {
  it('is waiting until a recent handshake, connected after, changed or missing when the peer is', () => {
    expect(siteStatus(row, [ours])).toEqual({ state: 'waiting', reason: null, last_handshake_sec: null, rx_bytes: null, tx_bytes: null, endpoint: null });
    expect(siteStatus(row, [{ ...ours, 'last-handshake': '1m5s', 'current-endpoint-address': '2001:db8::7', 'current-endpoint-port': '41820', rx: '10', tx: '20' }]))
      .toEqual({ state: 'connected', reason: null, last_handshake_sec: 65, rx_bytes: 10, tx_bytes: 20, endpoint: '[2001:db8::7]:41820' });
    expect(siteStatus(row, [{ ...ours, 'last-handshake': '3m' }])).toMatchObject({ state: 'waiting', last_handshake_sec: 180 });
    expect(siteStatus(row, [{ ...ours, 'last-handshake': '5s', disabled: 'true' }])).toMatchObject({
      state: 'waiting', reason: "The hub's peer for this site is disabled.",
    });
    expect(siteStatus(row, [])).toMatchObject({ state: 'missing', reason: "The hub has no peer with this site's key any more." });
    // Changed is told apart from gone: removing the site would refuse it, so the hub's peer is fixed first.
    expect(siteStatus(row, [{ ...ours, 'last-handshake': '5s', interface: 'wg-other' }])).toEqual({
      state: 'changed', reason: "The peer with this site's key is now on wg-other, not wg-sites. Fix or remove the peer on the hub first (Network Services → WireGuard).",
      last_handshake_sec: null, rx_bytes: null, tx_bytes: null, endpoint: null,
    });
  });
});

describe('reading the hub', () => {
  const state: HubState = {
    interfaces: [{ name: 'wg-sites', 'listen-port': '13231', 'public-key': KEY, running: 'true', disabled: 'false' }],
    peers: [ours, { interface: 'wg-other', 'allowed-address': '10.9.0.0/24' }] as Record<string, string>[],
    addresses: [
      { address: 'fd00::1/64', interface: 'wg-sites' },
      { address: '10.255.0.1/24', interface: 'wg-sites' },
      { address: '10.254.0.1/24', interface: 'wg-sites', disabled: 'true' },
      { address: '203.0.113.10/24', interface: 'ether1' },
    ] as Record<string, string>[],
  };
  it("gives an interface's addresses, IPv4 first, without disabled ones", () => {
    expect(interfaceAddresses(state, 'wg-sites')).toEqual(['10.255.0.1/24', 'fd00::1/64']);
    expect(hubInterfaces(state)).toEqual([{ name: 'wg-sites', listen_port: 13231, public_key: KEY, running: true, disabled: false,
      addresses: ['10.255.0.1/24', 'fd00::1/64'], peers: 1 }]);
  });
  it("counts the hub's addresses (without their prefix) and the interface's peers as taken", () => {
    expect(hubTaken(state, 'wg-sites')).toEqual(['fd00::1', '10.255.0.1', '203.0.113.10', '10.255.0.3/32']);
  });
});

describe('forwardingChange', () => {
  it('turns on local forwarding, keeping remote forwarding, and leaves it when on', () => {
    expect(forwardingChange('no')).toBe('local');
    expect(forwardingChange('remote')).toBe('both');
    expect(forwardingChange('false')).toBe('yes'); // RouterOS 6
    expect(forwardingChange(undefined)).toBe('local');
    for (const on of ['local', 'both', 'true', 'yes']) expect(forwardingChange(on)).toBeNull();
  });
});

describe('newJumpHostSite', () => {
  const hub = { name: 'hub-chr', site_id: 4 };
  it('makes a fleet-wide jump host for a fleet admin, the site one for its admin, none for anyone else', () => {
    expect(newJumpHostSite({ fleetAdmin: true, adminSites: [], memberSites: null }, hub)).toEqual({ ok: true, siteId: null });
    expect(newJumpHostSite({ fleetAdmin: false, adminSites: [4], memberSites: [4] }, hub)).toEqual({ ok: true, siteId: 4 });
    expect(newJumpHostSite({ fleetAdmin: false, adminSites: [], memberSites: null }, hub)).toMatchObject({ ok: false });
    expect(newJumpHostSite({ fleetAdmin: false, adminSites: [5], memberSites: [4, 5] }, hub)).toMatchObject({ ok: false });
  });
});

describe('input', () => {
  it('takes a WireGuard public key only', () => {
    expect(isWireguardKey(KEY)).toBe(true);
    expect(isWireguardKey(KEY.slice(1))).toBe(false);
    expect(isWireguardKey(`${KEY.slice(0, 42)}B=`)).toBe(false);
    expect(isWireguardKey(42)).toBe(false);
  });
  it('takes a host name or an address as the endpoint, never a port', () => {
    expect(parseEndpoint(' hub.example.net. ')).toBe('hub.example.net');
    expect(parseEndpoint('203.0.113.10')).toBe('203.0.113.10');
    expect(parseEndpoint('2001:db8::1')).toBe('2001:db8::1');
    for (const bad of ['hub.example.net:13231', '[2001:db8::1]', 'a b', '-hub.net', '1.2.3.999', '', 7, 'x\n.net']) expect(parseEndpoint(bad)).toBeNull();
  });
  it('names a site with 1 to 100 printable characters', () => {
    expect(parseSiteName('  Paris office ')).toBe('Paris office');
    expect(parseSiteName('')).toBeNull();
    expect(parseSiteName('x'.repeat(101))).toBeNull();
    expect(parseSiteName('a\tb')).toBeNull();
  });
  it('knows an address sites on the internet cannot dial', () => {
    for (const p of ['10.1.2.3', '172.16.0.1', '192.168.88.1', '100.64.0.1', '169.254.1.1', 'fd00::1', 'fe80::1']) expect(privateEndpoint(p)).toBe(true);
    for (const p of ['203.0.113.10', '172.32.0.1', '2001:db8::1', 'hub.example.net']) expect(privateEndpoint(p)).toBe(false);
  });
});
