import { isisLspsFrom, parseLspBody } from '../isisLsp';
import { routingPeersFrom } from '../routingPeers';

// revellion's CCR2004 on 7.25.2 (#564), trimmed.
const REVELLION_BODY = `nlpid: IP IP6
is-reach-ext:
    1920.1680.3301.01 20
ip-reach-ext:
    192.168.33.0/24 20
    192.168.34.0/30 20
    0.0.0.0/0 1
    192.168.28.0 1
    192.168.33.0/24 1
ip6-reach:
    ::1 0
    2001:9b1:35fe:fd00::/64 20
    ::/0 1
    2001:9b1:35fe:fd00::/64 1
`;

// The lab CHRs on 7.25.2: narrow and wide TLVs both.
const LAB_BODY = 'nlpid: IP IP6\nis-reach:\n    0010.0000.0002.01 20\nip-reach:\n    198.51.100.0/24 20\nip-reach:\n    10.71.1.0/24 1\n    198.51.100.0/24 1\nis-reach-ext:\n    0010.0000.0002.01 20\nip-reach-ext:\n    198.51.100.0/24 20\n    10.71.1.0/24 1\n    198.51.100.0/24 1\n';

describe('parseLspBody (#564)', () => {
  it('reads neighbours and IPv4 and IPv6 prefixes, each once at its lowest metric', () => {
    const b = parseLspBody(REVELLION_BODY);
    expect(b.protocols).toEqual(['IP', 'IP6']);
    expect(b.neighbors).toEqual([{ target: '1920.1680.3301.01', metric: 20 }]);
    expect(b.ipv4).toEqual([
      { target: '192.168.33.0/24', metric: 1 },
      { target: '192.168.34.0/30', metric: 20 },
      { target: '0.0.0.0/0', metric: 1 },
      // Printed without a length by RouterOS; kept as printed.
      { target: '192.168.28.0', metric: 1 },
    ]);
    expect(b.ipv6).toEqual([
      { target: '::1', metric: 0 },
      { target: '2001:9b1:35fe:fd00::/64', metric: 1 },
      { target: '::/0', metric: 1 },
    ]);
  });

  it('lists a neighbour sent in both narrow and wide TLVs once', () => {
    const b = parseLspBody(LAB_BODY);
    expect(b.neighbors).toEqual([{ target: '0010.0000.0002.01', metric: 20 }]);
    expect(b.ipv4.map((p) => p.target)).toEqual(['198.51.100.0/24', '10.71.1.0/24']);
  });

  it('copes with an empty body', () => {
    expect(parseLspBody('')).toEqual({ protocols: [], neighbors: [], ipv4: [], ipv6: [] });
  });
});

describe('isisLspsFrom', () => {
  it('splits the LSP ID into system, pseudonode and fragment', () => {
    const lsps = isisLspsFrom([
      { instance: 'test-isis', level: 'l2', 'lsp-id': '1920.1680.3301.01-00', age: '786', checksum: '0x6F5E', sequence: '0x2DC', body: 'is-reach-ext:\n    1920.1680.3301.00 0\n    1920.1680.3318.00 0\n' },
      { instance: 'test-isis', level: 'l2', 'lsp-id': '1920.1680.3301.00-01', age: '448', sequence: '0x176E', body: 'ip6-reach:\n    fdd1:ae48:a4e4:33::/64 1\n' },
      { instance: 'test-isis', level: 'l2', 'lsp-id': 'nonsense' },
    ]);
    expect(lsps.map((l) => [l.lspId, l.systemId, l.pseudonode, l.fragment, l.age])).toEqual([
      ['1920.1680.3301.00-01', '1920.1680.3301', false, 1, 448],
      ['1920.1680.3301.01-00', '1920.1680.3301', true, 0, 786],
    ]);
    expect(lsps[1].neighbors.map((n) => n.target)).toEqual(['1920.1680.3301.00', '1920.1680.3318.00']);
  });
});

describe('routingPeersFrom: IS-IS neighbours', () => {
  it('one row per adjacency, keyed by system ID, level and interface, with the neighbour MAC', () => {
    const [p] = routingPeersFrom({ bgpConnections: [], bgpSessions: [], ospfNeighbors: [], isisNeighbors: [
      { instance: 'test-isis', interface: 'bridge', 'level-type': 'l2', snpa: '04:f4:1c:04:ba:d8', srcid: '1920.1680.3318', state: 'up' },
    ] });
    expect(p).toEqual(expect.objectContaining({
      protocol: 'isis', key: 'test-isis|1920.1680.3318|l2|bridge', name: '1920.1680.3318', remoteId: '1920.1680.3318',
      detail: 'L2 · bridge', localInterface: 'bridge', remoteMac: '04:F4:1C:04:BA:D8', up: true,
    }));
  });

  it('is down in any state but up', () => {
    const [p] = routingPeersFrom({ bgpConnections: [], bgpSessions: [], ospfNeighbors: [], isisNeighbors: [
      { instance: 'i', interface: 'ether3', 'level-type': 'l1', snpa: 'n/a', srcid: '0010.0000.0002', state: 'init' },
    ] });
    expect([p.up, p.remoteMac]).toEqual([false, null]);
  });
});
