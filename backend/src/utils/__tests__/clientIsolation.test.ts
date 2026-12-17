import { parseHorizon, isolationPlan, vlanAccessPorts } from '../clientIsolation';

const ports: Record<string, string>[] = [
  { interface: 'ether2', bridge: 'bridge', horizon: 'none', hw: 'true' },
  { interface: 'ether3', bridge: 'bridge', horizon: '7', hw: 'false' },
  { interface: 'ether4', bridge: 'bridge', horizon: '5', hw: 'true' },
  { interface: 'wlan9', bridge: 'bridge', dynamic: 'true' },
];

describe('client isolation (#590)', () => {
  it('reads a horizon', () => {
    expect(parseHorizon('')).toEqual({ ok: true, value: null });
    expect(parseHorizon('none')).toEqual({ ok: true, value: null });
    expect(parseHorizon('12')).toEqual({ ok: true, value: 12 });
    expect(parseHorizon(4294967295)).toEqual({ ok: true, value: 4294967295 });
    expect(parseHorizon('0').ok).toBe(false);
    expect(parseHorizon('4294967296').ok).toBe(false);
    expect(parseHorizon('1e3').ok).toBe(false);
  });

  it('gives every tagged bridge port the horizon when on', () => {
    const plan = isolationPlan(['ether3', 'ether2', 'sfp1', 'wlan9'], ports, 7, true);
    expect(plan.map((p) => [p.name, p.bridge, p.horizon, p.wanted, p.change])).toEqual([
      ['ether2', 'bridge', null, '7', true],
      ['ether3', 'bridge', '7', '7', false],
      ['sfp1', null, null, '7', false],     // not a bridge port: nothing to set
      ['wlan9', null, null, '7', false],    // dynamic (a CAP's interface): not ours
    ]);
    expect(plan[0].hw).toBe(true);
  });

  it('when off, clears only ports still carrying its horizon', () => {
    const plan = isolationPlan(['ether2', 'ether3', 'ether4'], ports, 7, false);
    expect(plan.map((p) => [p.name, p.wanted, p.change])).toEqual([
      ['ether2', null, false],
      ['ether3', null, true],
      ['ether4', '5', false],   // set by hand to something else: left alone
    ]);
    expect(isolationPlan(['ether3'], ports, null, false)[0].change).toBe(false);
  });
});

describe('client isolation by VLAN (#590)', () => {
  const bridges = [{ name: 'bridge', 'vlan-filtering': 'true' }, { name: 'guest', 'vlan-filtering': 'false' }];
  const bports: Record<string, string>[] = [
    { interface: 'ether2', bridge: 'bridge', pvid: '20' },
    { interface: 'ether3', bridge: 'bridge', pvid: '20', 'frame-types': 'admit-only-vlan-tagged' },
    { interface: 'ether4', bridge: 'bridge', pvid: '20' },
    { interface: 'ether5', bridge: 'bridge', pvid: '30' },
    { interface: 'ether6', bridge: 'guest', pvid: '20' },
    { interface: 'wlan1', bridge: 'bridge', pvid: '20', dynamic: 'true' },
    { interface: 'ether7', bridge: 'bridge' },
  ];
  const bvlans = [{ bridge: 'bridge', 'vlan-ids': '20,30', tagged: 'bridge,ether4', untagged: 'ether2' }];

  it('picks the access ports of the VLAN, leaving out trunks, other VLANs, unfiltered bridges and dynamic ports', () => {
    expect(vlanAccessPorts(bridges, bports, bvlans, 20)).toEqual(['ether2']);
    expect(vlanAccessPorts(bridges, bports, bvlans, 30)).toEqual(['ether5']);
    expect(vlanAccessPorts(bridges, bports, bvlans, 1)).toEqual(['ether7']);
  });

  it('leaves a skipped port as it is and says why', () => {
    const plan = isolationPlan(['ether2', 'ether5'], [
      { interface: 'ether2', bridge: 'bridge', horizon: 'none' },
      { interface: 'ether5', bridge: 'bridge', horizon: 'none' },
    ], 1, true, new Map([['ether5', 'way up']]));
    expect(plan.find((p) => p.name === 'ether2')).toMatchObject({ wanted: '1', change: true });
    expect(plan.find((p) => p.name === 'ether5')).toMatchObject({ wanted: null, change: false, skip: 'way up' });
  });
});
