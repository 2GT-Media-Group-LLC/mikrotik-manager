import { applyRenumber, renumberPlan } from '../dhcpRenumber';
import type { DeviceCollector } from '../mikrotik/DeviceCollector';

function fake() {
  const writes: [string, string, Record<string, string>][] = [];
  const collector = {
    getDhcpServers: async () => [
      { '.id': '*1', name: 'dhcp1', interface: 'bridge1', 'address-pool': 'pool-lan' },
      { '.id': '*2', name: 'dhcp-guest', interface: 'vlan99', 'address-pool': 'pool-guest' },
    ],
    getDhcpNetworks: async () => [
      { '.id': '*A', address: '192.168.88.0/24', gateway: '192.168.88.1', 'dns-server': '192.168.88.1,1.1.1.1', netmask: '24' },
      { '.id': '*B', address: '10.99.0.0/24', gateway: '10.99.0.1' },
    ],
    getDhcpPools: async () => [
      { '.id': '*P', name: 'pool-lan', ranges: '192.168.88.10-192.168.88.254' },
      { '.id': '*G', name: 'pool-guest', ranges: '10.99.0.10-10.99.0.254' },
    ],
    getDhcpLeases: async () => [
      { address: '192.168.88.20', server: 'dhcp1', dynamic: 'false' },
      { address: '192.168.88.21', server: 'all', dynamic: 'false' },
      { address: '192.168.88.99', server: 'dhcp1', dynamic: 'true' },
      { address: '10.99.0.20', server: 'dhcp-guest', dynamic: 'false' },
    ],
    updateDhcpNetwork: async (id: string, p: Record<string, string>) => { writes.push(['network', id, p]); },
    updateDhcpPool: async (id: string, p: Record<string, string>) => { writes.push(['pool', id, p]); },
  };
  return { collector: collector as unknown as DeviceCollector, writes };
}

describe('dhcpRenumber', () => {
  it("moves the interface's DHCP network and pool to the new subnet, and nothing else", async () => {
    const { collector, writes } = fake();
    const plan = await renumberPlan(collector, 'bridge1', '192.168.88.1/24', '10.0.5.1/24');
    expect(plan).toMatchObject({ from: '192.168.88.0/24', to: '10.0.5.0/24', servers: ['dhcp1'], problems: [], staticLeases: 2 });
    expect(plan.changes.map((c) => `${c.menu} ${c.field}: ${c.from} -> ${c.to}`)).toEqual([
      'network address: 192.168.88.0/24 -> 10.0.5.0/24',
      'network gateway: 192.168.88.1 -> 10.0.5.1',
      'network dns-server: 192.168.88.1,1.1.1.1 -> 10.0.5.1,1.1.1.1',
      'pool ranges: 192.168.88.10-192.168.88.254 -> 10.0.5.10-10.0.5.254',
    ]);
    await applyRenumber(collector, plan);
    expect(writes).toEqual([
      ['network', '*A', { address: '10.0.5.0/24', gateway: '10.0.5.1', 'dns-server': '10.0.5.1,1.1.1.1' }],
      ['pool', '*P', { ranges: '10.0.5.10-10.0.5.254' }],
    ]);
  });

  it("changes the netmask with the prefix, and reports what doesn't fit", async () => {
    const { collector } = fake();
    const wider = await renumberPlan(collector, 'bridge1', '192.168.88.1/24', '10.0.4.1/23');
    expect(wider.problems).toEqual([]);
    expect(wider.changes.find((c) => c.field === 'netmask')).toMatchObject({ from: '24', to: '23' });

    const narrower = await renumberPlan(collector, 'bridge1', '192.168.88.1/24', '10.0.5.1/25');
    // The network takes the new prefix; the pool's top half has nowhere to go.
    expect(narrower.changes.find((c) => c.field === 'address')).toMatchObject({ to: '10.0.5.0/25' });
    expect(narrower.problems).toEqual(["Pool pool-lan (192.168.88.10-192.168.88.254) doesn't fit in 10.0.5.0/25."]);
  });

  it('has nothing to do without a DHCP server on the interface, or with the same subnet', async () => {
    const { collector } = fake();
    expect((await renumberPlan(collector, 'ether5', '192.168.88.1/24', '10.0.5.1/24')).changes).toEqual([]);
    const same = await renumberPlan(collector, 'bridge1', '192.168.88.1/24', '192.168.88.2/24');
    expect(same.changes).toEqual([]);
    expect(same.servers).toEqual([]);
  });
});
