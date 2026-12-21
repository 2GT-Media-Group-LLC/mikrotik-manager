import { describe, expect, it } from 'vitest';
import { linkHosts, wgDiagram, ipsecDiagram } from './tunnelDiagram';
import type { IpsecTunnelView, WgTunnelView } from '../services/api';

const base = { created_by: null, created_at: '', updated_at: '' };

const wg = (patch: Partial<WgTunnelView> = {}): WgTunnelView => ({
  ...base, id: 1, name: 'office', locked: false, auto_locked: false, lock_reason: null,
  config: {
    name: 'office', link: '172.31.254.0/30', routing: 'static',
    a: { deviceId: 1, subnets: ['192.168.50.0/24'], address: '203.0.113.10', port: 13231 },
    b: { deviceId: 2, subnets: ['192.168.51.0/24'], address: '', port: 13231 },
  },
  configured: { a: true, b: true },
  ends: [
    { end: 'a', device_id: 1, name: 'hq-rtr', site: 'HQ', deleted: false, state: 'up', last_handshake_sec: 12 },
    { end: 'b', device_id: 2, name: 'branch-rtr', site: 'Branch', deleted: false, state: 'down', last_handshake_sec: 4000 },
  ],
  ...patch,
});

describe('tunnel diagrams (#660)', () => {
  it('gives each end the address the backend gives it on the link', () => {
    expect(linkHosts('172.31.254.0/30')).toEqual({ a: '172.31.254.1/30', b: '172.31.254.2/30' });
    expect(linkHosts('172.31.254.4/31')).toEqual({ a: '172.31.254.4/31', b: '172.31.254.5/31' });
    expect(linkHosts('10.0.0.0/24')).toBeNull();
  });

  it('draws a WireGuard tunnel from what MikroMan stored and the last poll', () => {
    const d = wgDiagram(wg());
    expect(d.a).toMatchObject({ title: 'HQ', router: 'hq-rtr', wan: '203.0.113.10:13231', tunnelIp: '172.31.254.1/30', lans: ['192.168.50.0/24'], note: null });
    // The branch dials out from behind NAT.
    expect(d.b).toMatchObject({ title: 'Branch', wan: null, tunnelIp: '172.31.254.2/30' });
    // One end hearing the other recently is enough: the tunnel is up.
    expect(d.links).toEqual([expect.objectContaining({ state: 'up', stateText: 'Up, last handshake 12 s ago', detail: 'Encrypted, UDP 13231' })]);
    expect(d.routes[0]).toBe('HQ reaches 192.168.51.0/24 by static route via 172.31.254.2');
    expect(d.up).toBe(true);
  });

  it('says when a WireGuard tunnel is down or unpolled, and names ends by router when they share a site', () => {
    const down = wgDiagram(wg({ ends: wg().ends.map((e) => ({ ...e, state: 'down' as const, last_handshake_sec: 4000, site: 'HQ' })) }));
    expect(down.links[0]).toMatchObject({ state: 'down', stateText: 'No handshake for 67 min' });
    expect(down.up).toBe(false);
    expect([down.a.title, down.b.title]).toEqual(['hq-rtr', 'branch-rtr']);
    const fresh = wgDiagram(wg({ configured: { a: true }, ends: wg().ends.map((e) => ({ ...e, state: null, last_handshake_sec: null })) }));
    expect(fresh.links[0].state).toBe('unknown');
    expect(fresh.b.note).toBe('Not set up yet');
  });

  it('draws a route-based IPsec tunnel with two links and a hand-made end', () => {
    const t: IpsecTunnelView = {
      ...base, id: 2, name: 'dc', mode: 'route', configured: { a: true },
      config: {
        name: 'dc', mode: 'route', initiator: 'a', dh: 'ecp256', cipher: 'aes-256-gcm',
        a: { deviceId: 1, name: 'hq-rtr', subnets: ['10.1.0.0/16'] }, b: { deviceId: null, name: 'Colo firewall', subnets: ['10.9.0.0/16'] },
        links: [
          { aAddress: '203.0.113.10', bAddress: '198.51.100.20', tunnel: '172.31.253.0/30', distance: 1 },
          { aAddress: '192.0.2.10', bAddress: '198.51.100.20', tunnel: '172.31.253.4/30', distance: 2 },
        ],
      },
      ends: [
        { end: 'a', device_id: 1, name: 'hq-rtr', site: 'HQ', external: false, deleted: false, links: [
          { device_id: 1, tunnel_key: 'k1', status: 'up', state: 'established', uptime: '3d4h', last_change_at: '', updated_at: '' },
          { device_id: 1, tunnel_key: 'k2', status: 'down', state: 'no phase 2', uptime: null, last_change_at: '', updated_at: '' },
        ] },
        { end: 'b', device_id: null, name: 'Colo firewall', site: null, external: true, deleted: false, links: [null, null] },
      ],
    };
    const d = ipsecDiagram(t);
    expect(d.b).toMatchObject({ title: 'Colo firewall', wan: '198.51.100.20', tunnelIp: '172.31.253.2/30', note: 'Set up by hand, not managed by MikroMan' });
    expect(d.links.map((l) => [l.label, l.state, l.stateText, l.detail])).toEqual([
      ['Link 1, preferred', 'up', 'Up 3d4h', 'Encrypted, AES-256-GCM, distance 1'],
      ['Link 2', 'down', 'no phase 2', 'Encrypted, AES-256-GCM, distance 2'],
    ]);
    expect(d.routes[1]).toBe('Colo firewall reaches 10.1.0.0/16 by route via 172.31.253.1');
    expect(d.up).toBe(true);
    expect(ipsecDiagram({ ...t, mode: 'policy' }).routes[0]).toBe('HQ reaches 10.9.0.0/16 by IPsec policy');
  });
});
