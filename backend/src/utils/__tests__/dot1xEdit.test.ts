import {
  parseDot1xServer, parseDot1xClient, parseRadius, newSharedSecret, withVlanAttributes, vlanFromAttributes,
  planDot1xPvidFollow, describeDot1xFollow, dot1xPortVlans, dot1xPortPvids, parseDot1xServerBulk, DOT1X_BULK_MAX,
} from '../dot1xEdit';
import { randomBytes } from 'crypto';

describe('802.1X edits (#360)', () => {
  it('turns an authenticator into RouterOS fields', () => {
    expect(parseDot1xServer({
      interface: 'ether5', auth_types: ['dot1x', 'mac-auth'], accounting: true, retrans_timeout: 10,
      server_fail_vlan_id: 30, reject_vlan_id: 99, mac_auth_mode: 'mac-as-username-and-password',
      radius_mac_format: 'xx-xx-xx-xx-xx-xx', comment: 'Desk port',
    }, true)).toEqual({ fields: {
      interface: 'ether5', 'auth-types': 'dot1x,mac-auth', accounting: 'yes', 'retrans-timeout': '10s',
      'reject-vlan-id': '99', 'server-fail-vlan-id': '30', 'mac-auth-mode': 'mac-as-username-and-password',
      'radius-mac-format': 'xx-xx-xx-xx-xx-xx', comment: 'Desk port',
    } });
  });

  it('clears a VLAN or the re-authentication time with null, and leaves out what isn\'t sent', () => {
    expect(parseDot1xServer({ guest_vlan_id: null, reauth_timeout: null }, false))
      .toEqual({ fields: { 'guest-vlan-id': '', 'reauth-timeout': '' } });
    expect(parseDot1xServer({ reauth_timeout: 3600 }, false)).toEqual({ fields: { 'reauth-timeout': '3600s' } });
  });

  it('refuses what RouterOS would', () => {
    expect(parseDot1xServer({ auth_types: ['dot1x'] }, true)).toMatchObject({ field: 'interface' });
    expect(parseDot1xServer({ interface: 'ether1', auth_types: [] }, true)).toMatchObject({ field: 'auth_types' });
    expect(parseDot1xServer({ interface: 'ether1', auth_types: ['dot1x', 'dot1x'] }, true)).toMatchObject({ field: 'auth_types' });
    expect(parseDot1xServer({ guest_vlan_id: 4095 }, false)).toMatchObject({ field: 'guest_vlan_id' });
    expect(parseDot1xServer({ retrans_timeout: 0 }, false)).toMatchObject({ field: 'retrans_timeout' });
    expect(parseDot1xServer({ interface: 'a,b' }, false)).toMatchObject({ field: 'interface' });
    expect(parseDot1xServer({}, false)).toMatchObject({ error: 'Nothing to change.' });
    // RouterOS refuses a guest VLAN with MAC authentication on.
    expect(parseDot1xServer({ interface: 'ether1', auth_types: ['dot1x', 'mac-auth'], guest_vlan_id: 30 }, true)).toMatchObject({ field: 'guest_vlan_id' });
  });

  it('checks a supplicant, and never takes an encrypted password', () => {
    expect(parseDot1xClient({ interface: 'sfp1', eap_methods: ['eap-peap'], identity: 'sw1', password: 'pw' }, true))
      .toEqual({ fields: { interface: 'sfp1', 'eap-methods': 'eap-peap', identity: 'sw1', password: 'pw' } });
    expect(parseDot1xClient({ interface: 'sfp1', eap_methods: ['eap-tls'] }, true)).toMatchObject({ field: 'client_certificate' });
    expect(parseDot1xClient({ password: 'enc:a:b:c' }, false)).toMatchObject({ field: 'password' });
  });

  it('checks a RADIUS client entry', () => {
    expect(parseRadius({ address: '10.0.0.5', service: ['dot1x'], secret: 's3cret', timeout: 1000 }, true))
      .toEqual({ fields: { address: '10.0.0.5', service: 'dot1x', secret: 's3cret', timeout: '1000ms' } });
    expect(parseRadius({ address: 'evil;/system reboot', service: ['dot1x'], secret: 'x' }, true)).toMatchObject({ field: 'address' });
    expect(parseRadius({ address: '10.0.0.5', service: ['dot1x'] }, true)).toMatchObject({ field: 'secret' });
    expect(parseRadius({ src_address: null }, false)).toEqual({ fields: { 'src-address': '' } });
  });

  it('makes shared secrets from an even alphabet', () => {
    const a = newSharedSecret(randomBytes), b = newSharedSecret(randomBytes);
    expect(a).toMatch(/^[A-Za-z2-9]{32}$/);
    expect(a).not.toBe(b);
  });

  it('puts a user in a VLAN with the tunnel attributes, keeping the rest', () => {
    const a = withVlanAttributes('Mikrotik-Group:full,Tunnel-Private-Group-ID:10', 20);
    expect(a).toBe('Mikrotik-Group:full,Tunnel-Type:13,Tunnel-Medium-Type:6,Tunnel-Private-Group-ID:20');
    expect(vlanFromAttributes(a)).toBe(20);
    expect(withVlanAttributes(a, null)).toBe('Mikrotik-Group:full');
    expect(vlanFromAttributes('Mikrotik-Group:full')).toBeNull();
  });
});

describe('User Manager users (#360)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { parseUmUser } = require('../userManager') as typeof import('../userManager');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { isSealed } = require('../sealed') as typeof import('../sealed');
  const opts = { isSealed, withVlanAttributes };

  it('adds a user in a VLAN', () => {
    expect(parseUmUser({ name: 'alice', password: 'pw', group: 'default', vlan_id: 20 }, true, opts)).toEqual({ fields: {
      name: 'alice', password: 'pw', group: 'default', attributes: 'Tunnel-Type:13,Tunnel-Medium-Type:6,Tunnel-Private-Group-ID:20',
    } });
  });

  it('keeps the password when an edit leaves it empty, and refuses bad input', () => {
    expect(parseUmUser({ password: '', comment: 'x' }, false, opts)).toEqual({ fields: { comment: 'x' } });
    expect(parseUmUser({ name: 'bob' }, true, opts)).toMatchObject({ field: 'password' });
    expect(parseUmUser({ password: 'enc:a:b:c' }, false, opts)).toMatchObject({ field: 'password' });
    expect(parseUmUser({ attributes: 'not an attribute' }, false, opts)).toMatchObject({ field: 'attributes' });
    expect(parseUmUser({ attributes: '', vlan_id: 5000 }, false, opts)).toMatchObject({ field: 'vlan_id' });
    expect(parseUmUser({ attributes: 'Mikrotik-Group:full', vlan_id: null }, false, opts)).toEqual({ fields: { attributes: 'Mikrotik-Group:full' } });
  });
});

describe('802.1X fallback VLANs that follow the PVID (#656)', () => {
  const servers: Record<string, string>[] = [
    { '.id': '*1', interface: 'ether5', 'auth-types': 'dot1x,mac-auth', 'reject-vlan-id': '10', 'server-fail-vlan-id': '10' },
    { '.id': '*2', interface: 'ether6', 'reject-vlan-id': '10' },
    { '.id': '*3', interface: 'ether5', 'guest-vlan-id': '10', 'reject-vlan-id': '99' },
    { '.id': '*4', interface: 'access-ports', 'reject-vlan-id': '10' },
  ];

  it('moves the fallback VLANs that were the old PVID, on that port only', () => {
    expect(planDot1xPvidFollow(servers, 'ether5', 10, 20)).toEqual([
      { id: '*1', interface: 'ether5', from: 10, fields: { 'reject-vlan-id': '20', 'server-fail-vlan-id': '20' } },
      { id: '*3', interface: 'ether5', from: 10, fields: { 'guest-vlan-id': '20' } },
    ]);
  });

  it('leaves a fallback VLAN that was set to something else, and an interface list', () => {
    expect(planDot1xPvidFollow(servers, 'ether5', 99, 20)).toEqual([
      { id: '*3', interface: 'ether5', from: 99, fields: { 'reject-vlan-id': '20' } },
    ]);
    expect(planDot1xPvidFollow(servers, 'ether7', 10, 20)).toEqual([]);
  });

  it('moves nothing when the PVID stays or the old one is unknown', () => {
    expect(planDot1xPvidFollow(servers, 'ether5', 10, 10)).toEqual([]);
    expect(planDot1xPvidFollow(servers, 'ether5', null, 20)).toEqual([]);
  });

  it('says what moved', () => {
    expect(describeDot1xFollow(planDot1xPvidFollow(servers, 'ether5', 10, 20), 20))
      .toBe('802.1X guest, reject and server-down VLANs moved from 10 to 20 with the PVID');
    expect(describeDot1xFollow(planDot1xPvidFollow(servers, 'ether6', 10, 30), 30))
      .toBe('802.1X reject VLAN moved from 10 to 30 with the PVID');
    expect(describeDot1xFollow([], 30)).toBeNull();
  });
});

describe('the VLAN 802.1X put a port in (#656)', () => {
  it('reads each session as RouterOS 7.25 prints it', () => {
    const m = dot1xPortVlans([
      { interface: 'ether2', 'client-mac': '02:00:00:00:00:01', 'vlan-id': '30', 'auth-info': 'mac-auth' },
      { interface: 'ether3', 'vlan-id': '20', 'auth-info': 'mac-auth (reject vlan)' },
      { interface: 'ether4', 'client-mac': '00:00:00:00:00:00', 'vlan-id': '20', 'auth-info': 'dot1x (guest vlan)' },
      { interface: 'ether5', 'vlan-id': '20', 'auth-info': 'dot1x (server fail vlan)' },
      { interface: 'ether6', 'auth-info': 'dot1x' },
      { interface: 'ether7', 'vlan-id': '5000', 'auth-info': 'dot1x' },
    ]);
    expect(Object.fromEntries(m)).toEqual({
      ether2: { vlan: 30, source: 'radius' },
      ether3: { vlan: 20, source: 'reject' },
      ether4: { vlan: 20, source: 'guest' },
      ether5: { vlan: 20, source: 'server-fail' },
    });
  });
});

describe('ports for the 802.1X form (#656)', () => {
  it('gives each port its PVID and whether its bridge filters VLANs', () => {
    expect(dot1xPortPvids(
      [{ interface: 'ether2', bridge: 'br1', pvid: '20' }, { interface: 'ether3', bridge: 'br2' },
        { interface: 'wifi1', bridge: 'br1', pvid: '30', dynamic: 'true' }],
      [{ name: 'br1', 'vlan-filtering': 'true' }, { name: 'br2', 'vlan-filtering': 'false' }],
    )).toEqual({
      ether2: { bridge: 'br1', pvid: 20, vlan_filtering: true },
      ether3: { bridge: 'br2', pvid: 1, vlan_filtering: false },
    });
  });
});

describe('802.1X on many ports at once (#670)', () => {
  const port = (iface: string, vlan: number) => ({ interface: iface, auth_types: ['dot1x', 'mac-auth'], reject_vlan_id: vlan, server_fail_vlan_id: vlan, mac_auth_mode: 'mac-as-username' });

  it('takes one body per port, each with its own fallback VLANs', () => {
    const r = parseDot1xServerBulk({ servers: [port('ether2', 10), port('ether3', 20)] });
    expect('servers' in r && r.servers.map((f) => [f.interface, f['reject-vlan-id'], f['server-fail-vlan-id']])).toEqual([['ether2', '10', '10'], ['ether3', '20', '20']]);
  });

  it('refuses an empty list, too many ports, or a port twice', () => {
    expect(parseDot1xServerBulk({})).toHaveProperty('error');
    expect(parseDot1xServerBulk({ servers: [] })).toHaveProperty('error');
    expect(parseDot1xServerBulk({ servers: Array.from({ length: DOT1X_BULK_MAX + 1 }, (_, i) => port(`ether${i + 1}`, 10)) })).toHaveProperty('error');
    expect(parseDot1xServerBulk({ servers: [port('ether2', 10), port('ether2', 20)] })).toMatchObject({ error: 'ether2 is in the list twice.' });
  });

  it('names the port whose settings are wrong', () => {
    expect(parseDot1xServerBulk({ servers: [port('ether2', 10), port('ether3', 5000)] })).toMatchObject({ error: 'ether3: A VLAN ID is 1 to 4094.', field: 'reject_vlan_id' });
    expect(parseDot1xServerBulk({ servers: ['ether2'] })).toHaveProperty('error');
  });
});
