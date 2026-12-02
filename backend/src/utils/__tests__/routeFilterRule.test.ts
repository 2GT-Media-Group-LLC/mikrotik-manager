import { buildFilterRule, describeFilterRule, filterFieldsProblem, parseFilterRule, type FilterFields } from '../routeFilterRule';

describe('routeFilterRule', () => {
  it('builds v7 rules from v6-style fields', () => {
    expect(buildFilterRule({ action: 'accept' })).toBe('accept;');
    expect(buildFilterRule({ dst: '10.0.0.0/8', dstLen: '8-24', protocol: 'bgp', setLocalPref: '200', action: 'accept' }))
      .toBe('if (dst in 10.0.0.0/8 && dst-len in 8-24 && protocol bgp) { set bgp-local-pref 200; accept; }');
    expect(buildFilterRule({ dst: '0.0.0.0/0', dstExact: true, action: 'reject' })).toBe('if (dst == 0.0.0.0/0) { reject; }');
    expect(buildFilterRule({ asPath: '^(65001|65002)', setPrepend: '3', addCommunities: '65000:100, no-export', action: 'jump', jumpChain: 'bgp-out-2' }))
      .toBe('if (bgp-as-path "^(65001|65002)") { set bgp-path-prepend 3; append bgp-communities 65000:100,no-export; jump bgp-out-2; }');
    expect(buildFilterRule({ dst: 'customers', dstLen: '24', remoteAs: '65010', ospfType: 'ext2', table: 'main', setDistance: '+1', setMed: '50', setPrefSrc: '10.1.1.1', setBlackhole: true, action: 'return' }))
      .toBe('if (dst in customers && dst-len == 24 && bgp-input-remote-as == 65010 && ospf-type ext2 && rtab main) { set distance +1; set bgp-out-med 50; set pref-src 10.1.1.1; set blackhole yes; return; }');
  });

  it("refuses values that aren't what the field takes, so nothing can break out of the rule", () => {
    const p = (f: Partial<FilterFields>) => filterFieldsProblem({ action: 'accept', ...f });
    expect(p({ dst: '10.0.0.0/8) { accept; } if (dst in 0.0.0.0/0' })).toMatch(/isn't a prefix/);
    expect(p({ asPath: '^1"; reject' })).toMatch(/AS path/);
    expect(p({ asPath: '^1) { accept; } if (dst in 0.0.0.0/0' })).toMatch(/AS path/);
    expect(p({ addCommunities: '65000:1;reject' })).toMatch(/Communities/);
    expect(p({ dstLen: '24-16' })).toMatch(/smaller first/);
    expect(p({ action: 'jump' } as Partial<FilterFields>)).toMatch(/chain to jump/);
    expect(p({ setPrepend: '20' })).toMatch(/1 to 16/);
    expect(p({ protocol: 'eigrp' })).toMatch(/protocol/);
    expect(p({ dst: '2001:db8::/32', setPrefSrc: '2001:db8::1' })).toBeNull();
  });

  it('reads back what it builds, and leaves other rules to text', () => {
    const cases: FilterFields[] = [
      { action: 'accept' },
      { dst: '10.0.0.0/8', dstLen: '8-24', protocol: 'bgp', setLocalPref: '200', action: 'accept' },
      { dst: '0.0.0.0/0', dstExact: true, action: 'reject' },
      { asPath: '^65001 65002', setPrepend: '3', addCommunities: '65000:100,no-export', action: 'jump', jumpChain: 'out2' },
    ];
    for (const f of cases) expect(parseFilterRule(buildFilterRule(f))).toEqual(f);
    // RouterOS's own spacing.
    expect(parseFilterRule('if ( dst in 192.168.1.0/24 && dst-len>24 ) {set distance +1; accept}')).toBeNull(); // dst-len>24: text
    expect(parseFilterRule('if (dst in 192.168.0.0/16) {set distance +1; accept} else {reject}')).toBeNull();
    expect(parseFilterRule('if (not bgp-network) { reject; }')).toBeNull();
    expect(parseFilterRule('if (dst in 10.0.0.0/8) { accept; reject; }')).toBeNull();
    expect(parseFilterRule('if (dst in 10.0.0.0/8) {accept}')).toEqual({ dst: '10.0.0.0/8', action: 'accept' });
    // Unquoted, as written by hand, reads too.
    expect(parseFilterRule('if (bgp-as-path ^65001) {accept}')).toEqual({ asPath: '^65001', action: 'accept' });
    expect(describeFilterRule('if (dst in 10.0.0.0/8 && protocol bgp) { set bgp-local-pref 200; accept; }')).toBe('10.0.0.0/8, bgp → set local-pref 200, accept');
    expect(describeFilterRule('reject;')).toBe('every route → reject');
  });
});
