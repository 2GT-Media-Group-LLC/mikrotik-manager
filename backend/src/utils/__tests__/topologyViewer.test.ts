import { topologyForViewer, sitesForViewer, siteGroupsForViewer } from '../topologyViewer';
import { topologyOnlyAllows } from '../../middleware/auth';

describe('topologyOnlyAllows (D85)', () => {
  it('lets a topology viewer read the map, site names and its own account', () => {
    for (const [m, p] of [
      ['GET', '/api/topology'], ['GET', '/api/sites'], ['GET', '/api/site-groups'], ['GET', '/api/settings'],
      ['GET', '/api/auth/me'], ['HEAD', '/api/auth/me'], ['POST', '/api/auth/logout'], ['PUT', '/api/auth/password'],
      ['GET', '/api/system/version'],
    ]) expect(topologyOnlyAllows(m, p)).toBe(true);
  });

  it('refuses everything else, including the map with anything after it', () => {
    for (const [m, p] of [
      ['GET', '/api/devices'], ['GET', '/api/devices/1'], ['GET', '/api/clients'], ['GET', '/api/topology/neighbours'],
      ['GET', '/api/topologyx'], ['POST', '/api/topology/discover'], ['PUT', '/api/topology/layout'],
      ['GET', '/api/sites/1'], ['POST', '/api/sites'], ['GET', '/api/settings/users'], ['DELETE', '/api/auth/logout'],
      ['GET', '/api/events'], ['GET', '/api/system/telemetry'], ['GET', '/api/topology/../devices'],
    ]) expect(topologyOnlyAllows(m, p)).toBe(false);
  });
});

describe('topologyForViewer', () => {
  const body = {
    devices: [{ id: 1, name: 'core', status: 'online', device_type: 'router', wifi_role: 'none', site_id: 2,
      ip_address: '10.0.0.1', model: 'CCR2004', ros_version: '7.25', serial_number: 'ABC', notes: 'secret' }],
    links: [{ id: 5, from_device_id: 1, to_device_id: null, from_interface: 'ether1', neighbor_identity: 'isp-modem',
      neighbor_address: '192.0.2.1', neighbor_mac: 'AA:BB:CC:00:11:22', neighbor_platform: 'Linux' }],
    externalNodes: [{ id: 'ext:aa', name: 'isp-modem', address: '192.0.2.1', platform: 'Linux', mac: 'AA:BB', caps: 'router', description: 'v1.2' }],
    nodes: [{ id: 3, name: 'NAS', kind: 'nas', address: '10.0.0.9', notes: 'admin/admin', monitor: { state: 'online', reason: null, last_ok_at: '2026-06-01T12:00:00Z', latency_ms: 3 } }],
    hiddenLinks: [{ key: 'x', label: 'y', hiddenAt: 't', hiddenBy: 'rich' }],
    clients: [{ mac: 'aa' }],
    layout: { positions: { 'dev:1': { x: 1, y: 2 } }, anchors: {}, colors: {} },
  };

  it('keeps the shape, names and status, and drops every detail', () => {
    const out = topologyForViewer(body) as typeof body;
    expect(out.devices).toEqual([{ id: 1, name: 'core', status: 'online', device_type: 'router', wifi_role: 'none', site_id: 2 }]);
    expect(out.links[0]).toMatchObject({ id: 5, from_interface: 'ether1', neighbor_identity: 'isp-modem', neighbor_address: null, neighbor_mac: null, neighbor_platform: null });
    expect(out.externalNodes[0]).toEqual({ id: 'ext:aa', name: 'isp-modem', caps: 'router', address: '', platform: '', mac: '' });
    // Online or offline as for devices, not since when or how fast (#708).
    expect(out.nodes[0]).toEqual({ id: 3, name: 'NAS', kind: 'nas', address: null, notes: null, monitor: { state: 'online' } });
    expect(out.hiddenLinks).toEqual([]);
    expect('clients' in out).toBe(false);
    expect(out.layout).toEqual(body.layout);
    const text = JSON.stringify(out);
    for (const secret of ['10.0.0.1', 'CCR2004', '7.25', 'ABC', 'secret', '192.0.2.1', 'AA:BB', 'admin/admin', 'rich']) {
      expect(text).not.toContain(secret);
    }
  });

  it('sites and groups: names only', () => {
    expect(sitesForViewer([{ id: 1, name: 'HQ', address: '1 Main St', notes: 'gate code', location_lat: 1, group_id: 4, group_name: 'East', is_default: true }]))
      .toEqual([{ id: 1, name: 'HQ', group_id: 4, group_name: 'East', is_default: true }]);
    expect(siteGroupsForViewer([{ id: 4, name: 'East', notes: 'n', site_ids: [1], device_count: 3 }]))
      .toEqual([{ id: 4, name: 'East', site_ids: [1] }]);
  });

  it('the internet: whether the WAN is up, not its interface or address', () => {
    const out = topologyForViewer({ internet: [{ extId: 'ext-efg', sourceId: 2, gateway: 'EFG', ok: true, wan: [{ iface: 'eth2', address: '203.0.113.7', up: true, speedMbps: 10000, isp: { asn: 64500, org: 'Example Fiber', country: 'US' } }] }] });
    expect(out.internet).toEqual([{ extId: 'ext-efg', gateway: 'EFG', ok: true, wan: [{ iface: null, address: '', up: true, speedMbps: null, isp: { asn: null, org: 'Example Fiber', country: null } }] }]);
  });
});
