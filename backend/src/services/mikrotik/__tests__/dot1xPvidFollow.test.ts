// A port's PVID change moves its 802.1X fallback VLANs with it (#656), in the
// same request, so Review changes lists both writes. Runs the real client's
// preview recording over a fake device.
jest.mock('../../../utils/crypto', () => ({ decrypt: (s: string) => s }));
jest.mock('../../../config/database');
jest.mock('../../../config/influxdb');
jest.mock('../../../utils/oui');
jest.mock('../../../utils/serverArp');

import { DeviceCollector, type DeviceRow } from '../DeviceCollector';
import { RouterOSClient } from '../RouterOSClient';
import { runInPreview, type PreviewContext } from '../../../utils/previewContext';

const device: DeviceRow = {
  id: 1, name: 'sw1', ip_address: '192.0.2.10', api_port: 8728, api_username: 'admin',
  api_password_encrypted: 'x', jump_host_id: null, device_type: 'switch', status: 'online',
};

/** A switch: ether5 in br1 with PVID 10, 802.1X on it with reject and server-fail VLAN 10. */
function fakeSwitch() {
  const rows: Record<string, Record<string, string>[]> = {
    '/interface/bridge/port': [{ '.id': '*5', interface: 'ether5', bridge: 'br1', pvid: '10' }],
    '/interface/bridge': [{ '.id': '*B', name: 'br1', 'vlan-filtering': 'true' }],
    '/interface/bridge/vlan': [{ '.id': '*V1', bridge: 'br1', 'vlan-ids': '10', untagged: 'ether5', tagged: '' }],
    '/interface/dot1x/server': [{ '.id': '*D1', interface: 'ether5', 'auth-types': 'mac-auth', 'reject-vlan-id': '10', 'server-fail-vlan-id': '10' }],
  };
  const sent: [string, Record<string, string>][] = [];
  const client = new RouterOSClient(device.ip_address, 8728, 'admin', 'x');
  (client as unknown as { _executeRaw: unknown })._executeRaw = async (cmd: string, params: Record<string, string>, queries: string[]) => {
    const path = cmd.replace(/\/[^/]+$/, '');
    if (cmd.endsWith('/print')) {
      const want = queries.map((q) => q.slice(1).split('=')) as [string, string][];
      return (rows[path] ?? []).filter((r) => want.every(([k, v]) => r[k] === v));
    }
    sent.push([cmd, params]);
    return [];
  };
  const c = new DeviceCollector(device);
  (c as unknown as { client: unknown }).client = client;
  return { c, sent };
}

describe('PVID change with 802.1X on the port (#656)', () => {
  it('moves the fallback VLANs that were the old PVID', async () => {
    const { c, sent } = fakeSwitch();
    const r = await c.setPortVlanConfig('ether5', 20, [], [20], 'access');
    expect(r.dot1x).toEqual([{ id: '*D1', interface: 'ether5', from: 10, fields: { 'reject-vlan-id': '20', 'server-fail-vlan-id': '20' } }]);
    const cmds = sent.map(([cmd]) => cmd);
    // Straight after the PVID, before the VLAN table.
    expect(cmds.slice(0, 2)).toEqual(['/interface/bridge/port/set', '/interface/dot1x/server/set']);
    expect(sent[1][1]).toEqual({ '.id': '*D1', 'reject-vlan-id': '20', 'server-fail-vlan-id': '20' });
  });

  it('leaves them for a timed change', async () => {
    const { c, sent } = fakeSwitch();
    const r = await c.setPortVlanConfig('ether5', 20, [], [20], 'access', false, false, { followDot1x: false });
    expect(r.dot1x).toBeUndefined();
    expect(sent.some(([cmd]) => cmd.startsWith('/interface/dot1x'))).toBe(false);
  });

  it('shows both writes in Review changes, and sends nothing', async () => {
    const { c, sent } = fakeSwitch();
    const ctx: PreviewContext = { steps: [], skippedDbWrites: 0 };
    await runInPreview(ctx, () => c.setPortVlanConfig('ether5', 20, [], [20], 'access'));
    expect(sent).toEqual([]);
    const pvid = ctx.steps.find((s) => s.path === '/interface/bridge/port');
    const d1x = ctx.steps.find((s) => s.path === '/interface/dot1x/server');
    expect(pvid?.changes).toContainEqual({ field: 'pvid', from: '10', to: '20' });
    expect(d1x).toMatchObject({ action: 'set' });
    expect(d1x?.changes).toEqual([
      { field: 'reject-vlan-id', from: '10', to: '20' },
      { field: 'server-fail-vlan-id', from: '10', to: '20' },
    ]);
    expect(d1x?.cli).toBe('/interface dot1x server set *D1 reject-vlan-id=20 server-fail-vlan-id=20');
  });
});
