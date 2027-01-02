import { hostMacs, nameHosts, type KnownClient, type KnownNeighbor } from '../topologyHosts';
import type { LinkRow } from '../../services/topology/buildTopology';

const link = (over: Partial<LinkRow>): LinkRow => ({
  id: 1, from_device_id: 1, from_interface: 'ether4', to_interface: null, to_device_id: null,
  neighbor_address: null, neighbor_identity: '', neighbor_platform: '', neighbor_mac: null,
  stp_role: null, stp_state: null, bridge_name: null, neighbor_caps: null, link_type: 'lldp', discovered_by: 'lldp',
  from_device_name: 'switch', to_device_name: null, ...over,
});
const client = (over: Partial<KnownClient>): KnownClient => ({ mac: 'aa:00:00:00:00:01', site_id: 1, name: null, address: null, ...over });
const site = (id: number) => id; // device 1 is in site 1, device 2 in site 2
const name = (l: LinkRow, clients: KnownClient[] = [], known = new Map<string, KnownNeighbor>()) => nameHosts([l], clients, site, known)[0];
const pc = { host_id: 'ext-pc', neighbor_mac: 'AA:00:00:00:00:01' };

describe('computers in the links table (#750)', () => {
  it('looks up only the hosts, each once', () => {
    expect(hostMacs([link(pc), link({ ...pc, id: 2 }), link({ neighbor_mac: 'AA:00:00:00:00:02' }), link({ host_id: 'ext-x' })]))
      .toEqual(['aa:00:00:00:00:01']);
  });

  it('leaves other links as they are', () => {
    const l = link({ neighbor_mac: 'AA:00:00:00:00:01', neighbor_identity: 'core' });
    expect(name(l, [client({ name: 'laptop' })])).toEqual(l);
  });

  it('names one from the client with its MAC, in the same site only', () => {
    expect(name(link(pc), [client({ name: 'laptop', address: '192.0.2.9' })]).host).toEqual({ name: 'laptop', address: '192.0.2.9', computer: true });
    expect(name(link({ ...pc, from_device_id: 2 }), [client({ name: 'laptop' })]).host).toBeNull();
  });

  it('has nothing to say about one nobody knows', () => {
    const out = name(link(pc));
    expect(out.host).toBeNull();
    expect(out).not.toHaveProperty('host_id');
    expect(name(link(pc), [client({})]).host).toBeNull();
  });

  it('keeps one with only an address or a platform', () => {
    expect(name(link({ ...pc, neighbor_address: '192.0.2.7' })).host).toEqual({ name: null, address: '192.0.2.7', computer: true });
    expect(name(link({ ...pc, neighbor_platform: 'Darwin' })).host).toEqual({ name: 'Darwin', address: null, computer: true });
  });

  it('puts the name the map uses first', () => {
    const known = new Map([['ext-pc', { name: 'Lobby printer', computer: false }]]);
    expect(name(link(pc), [client({ name: 'npi1234' })], known).host).toEqual({ name: 'Lobby printer', address: null, computer: false });
  });
});
