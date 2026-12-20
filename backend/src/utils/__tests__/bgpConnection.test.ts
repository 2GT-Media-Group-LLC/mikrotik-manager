import { parseBgpConnection, bgpOptionParams, parseBgpInstance, parseOspfInstance, ospfInstanceChange } from '../bgpConnection';

describe('parseBgpConnection', () => {
  it('accepts the form as the Routing tab sends it', () => {
    expect(parseBgpConnection({ name: 'isp1', 'remote.address': '203.0.113.1', 'remote.as': '64512', 'local.role': 'ebgp', local_as: '65000' }))
      .toEqual({ name: 'isp1', remoteAddress: '203.0.113.1', remoteAs: '64512', role: 'ebgp', localAs: '65000', instance: null, options: {} });
  });
  it('local AS and instance are optional', () => {
    expect(parseBgpConnection({ name: 'p', remote_address: '2001:db8::1', remote_as: 4200000000 }))
      .toMatchObject({ remoteAddress: '2001:db8::1', remoteAs: '4200000000', role: 'ebgp', localAs: null, instance: null });
  });
  it('refuses bad input instead of passing it to RouterOS', () => {
    expect(parseBgpConnection({ name: 'a b', 'remote.address': '1.2.3.4', 'remote.as': '1' })).toHaveProperty('error');
    expect(parseBgpConnection({ name: 'p', 'remote.address': 'example.com', 'remote.as': '1' })).toHaveProperty('error');
    expect(parseBgpConnection({ name: 'p', 'remote.address': '1.2.3.4', 'remote.as': '0' })).toHaveProperty('error');
    expect(parseBgpConnection({ name: 'p', 'remote.address': '1.2.3.4', 'remote.as': '4294967296' })).toHaveProperty('error');
    expect(parseBgpConnection({ name: 'p', 'remote.address': '1.2.3.4', 'remote.as': '1', 'local.role': 'evil' })).toHaveProperty('error');
    expect(parseBgpConnection({ name: 'p', 'remote.address': '1.2.3.4', 'remote.as': '1', local_as: 'abc' })).toHaveProperty('error');
  });
});

describe('BGP connection options (#629)', () => {
  const base = { name: 'isp1', 'remote.address': '203.0.113.1', 'remote.as': '64512' };

  it('reads multihop, BFD, the MD5 password, filters and affinity', () => {
    const p = parseBgpConnection({ ...base, multihop: true, use_bfd: 'no', tcp_md5_key: 's3cret', input_filter: 'isp-in',
      output_filter: 'isp-out', input_affinity: 'alone', output_affinity: 'main' });
    expect(p).toMatchObject({ options: { multihop: true, useBfd: false, tcpMd5Key: 's3cret', inputFilter: 'isp-in', outputFilter: 'isp-out', inputAffinity: 'alone', outputAffinity: 'main' } });
  });

  it('refuses options RouterOS would not take', () => {
    expect(parseBgpConnection({ ...base, multihop: 'maybe' })).toHaveProperty('error');
    expect(parseBgpConnection({ ...base, input_filter: 'a b' })).toHaveProperty('error');
    expect(parseBgpConnection({ ...base, output_affinity: 'fast' })).toHaveProperty('error');
    expect(parseBgpConnection({ ...base, tcp_md5_key: 'x\ny' })).toHaveProperty('error');
  });

  it('sets what is given and unsets a cleared filter or affinity', () => {
    expect(bgpOptionParams({ multihop: true, tcpMd5Key: '', inputFilter: 'in', outputFilter: '', inputAffinity: '' })).toEqual({
      set: { multihop: 'yes', 'tcp-md5-key': '', 'input.filter': 'in' },
      unset: ['output.filter-chain', 'input.affinity'],
    });
    expect(bgpOptionParams({}).set).toEqual({});
  });

  it('uses the RouterOS 6 peer names, which have no affinity', () => {
    expect(bgpOptionParams({ useBfd: true, inputFilter: 'in', outputFilter: '', inputAffinity: 'alone' }, true)).toEqual({
      set: { 'use-bfd': 'yes', 'in-filter': 'in' }, unset: ['out-filter'],
    });
  });
});

describe('more BGP connection options (#629, Ron)', () => {
  const base = { name: 'isp1', 'remote.address': '203.0.113.1' };

  it('takes no remote AS, so RouterOS 7 uses the peer\'s', () => {
    expect(parseBgpConnection(base)).toMatchObject({ remoteAs: null });
    expect(parseBgpConnection({ ...base, 'remote.as': '' })).toMatchObject({ remoteAs: null });
    expect(parseBgpConnection({ ...base, 'remote.as': 'abc' })).toHaveProperty('error');
  });

  it('reads the advertised networks, local address and nexthop choice', () => {
    expect(parseBgpConnection({ ...base, output_network: 'bgp-out', local_address: '10.0.0.2', nexthop_choice: 'force-self' }))
      .toMatchObject({ options: { outputNetwork: 'bgp-out', localAddress: '10.0.0.2', nexthopChoice: 'force-self' } });
    expect(parseBgpConnection({ ...base, local_address: 'eth1' })).toHaveProperty('error');
    expect(parseBgpConnection({ ...base, nexthop_choice: 'self' })).toHaveProperty('error');
    expect(parseBgpConnection({ ...base, output_network: 'a b' })).toHaveProperty('error');
  });

  it('sets them on RouterOS 7, unsets them when cleared, and leaves 6 alone', () => {
    expect(bgpOptionParams({ outputNetwork: 'bgp-out', localAddress: '', nexthopChoice: 'default' })).toEqual({
      set: { 'nexthop-choice': 'default', 'output.network': 'bgp-out' }, unset: ['local.address'],
    });
    expect(bgpOptionParams({ outputNetwork: 'bgp-out', localAddress: '10.0.0.2', nexthopChoice: 'propagate' }, true)).toEqual({
      set: { 'nexthop-choice': 'propagate' }, unset: [],
    });
  });
});

describe('Ron\'s further BGP settings (#629)', () => {
  const base = { name: 'isp1', 'remote.address': '203.0.113.1' };

  it('reads default originate, redistribute, keep sent attributes, remove private AS and accepted prefixes', () => {
    expect(parseBgpConnection({ ...base, default_originate: 'if-installed', redistribute: ['connected', 'static', 'connected'],
      keep_sent_attributes: true, remove_private_as: 'yes', accept_nlri: 'isp-prefixes' })).toMatchObject({
      options: { defaultOriginate: 'if-installed', redistribute: ['connected', 'static'], keepSentAttributes: true, removePrivateAs: true, acceptNlri: 'isp-prefixes' },
    });
    expect(parseBgpConnection({ ...base, redistribute: 'connected,kernel' })).toHaveProperty('error');
    expect(parseBgpConnection({ ...base, default_originate: 'sometimes' })).toHaveProperty('error');
  });

  it('writes them under RouterOS 7\'s names, unsetting an empty redistribute and a cleared list', () => {
    expect(bgpOptionParams({ defaultOriginate: 'always', redistribute: [], keepSentAttributes: false, removePrivateAs: true, acceptNlri: '' })).toEqual({
      set: { 'output.default-originate': 'always', 'output.remove-private-as': 'yes', 'output.keep-sent-attributes': 'no' },
      unset: ['output.redistribute', 'input.accept-nlri'],
    });
  });

  it('uses RouterOS 6\'s names for the two its peers have', () => {
    expect(bgpOptionParams({ defaultOriginate: 'never', removePrivateAs: false, redistribute: ['static'], keepSentAttributes: true, acceptNlri: 'x' }, true)).toEqual({
      set: { 'default-originate': 'never', 'remove-private-as': 'no' }, unset: [],
    });
  });
});

describe('BGP and OSPF instances (#629)', () => {
  it('checks a BGP instance', () => {
    expect(parseBgpInstance({ name: 'default', as: '65001', router_id: '10.0.0.1' })).toEqual({ name: 'default', as: '65001', routerId: '10.0.0.1', comment: null });
    expect(parseBgpInstance({ name: 'default', as: 'x' })).toHaveProperty('error');
    expect(parseBgpInstance({ name: 'default', as: '65001', router_id: 'loopback' })).toHaveProperty('error');
  });

  it('checks an OSPF instance, passing only what\'s known', () => {
    expect(parseOspfInstance({ name: 'v2', 'router-id': '10.0.0.1', disabled: 'yes' })).toEqual({ name: 'v2', 'router-id': '10.0.0.1' });
    expect(parseOspfInstance({ name: 'v3', version: '4' })).toHaveProperty('error');
  });
});

describe('OSPF instance options (#659)', () => {
  it('adds an instance with its filters, default route and redistribution', () => {
    expect(parseOspfInstance({ name: 'v2', router_id: '10.255.0.1', originate_default: 'if-installed', in_filter_chain: 'ospf-in', out_filter_chain: 'ospf-out', redistribute: ['connected', 'static'] }))
      .toEqual({ name: 'v2', 'router-id': '10.255.0.1', 'originate-default': 'if-installed', 'in-filter-chain': 'ospf-in', 'out-filter-chain': 'ospf-out', redistribute: 'connected,static' });
    // never is RouterOS's own, so it isn't sent on add.
    expect(parseOspfInstance({ name: 'v2', originate_default: 'never', redistribute: '' })).toEqual({ name: 'v2' });
    expect(parseOspfInstance({ name: 'v2', originate_default: 'sometimes' })).toEqual({ error: expect.stringMatching(/Originate default/) });
    expect(parseOspfInstance({ name: 'v2', in_filter_chain: 'bad chain' })).toEqual({ error: expect.stringMatching(/In filter/) });
    expect(parseOspfInstance({ name: 'v2', redistribute: 'copy' })).toEqual({ error: expect.stringMatching(/Redistribute/) });
  });

  it('changes an instance: empty filters are unset, an empty router ID goes back to main', () => {
    expect(ospfInstanceChange({ router_id: '', originate_default: 'always', in_filter_chain: 'ospf-in', out_filter_chain: '', redistribute: [] }))
      .toEqual({ set: { 'router-id': 'main', 'originate-default': 'always', 'in-filter-chain': 'ospf-in', redistribute: '' }, unset: ['out-filter-chain'] });
    expect(ospfInstanceChange({ name: 'v2' })).toEqual({ error: 'Nothing to change' });
  });
});
