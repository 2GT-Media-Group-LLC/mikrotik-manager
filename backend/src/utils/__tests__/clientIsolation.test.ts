import { parseHorizon, isolationPlan } from '../clientIsolation';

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
