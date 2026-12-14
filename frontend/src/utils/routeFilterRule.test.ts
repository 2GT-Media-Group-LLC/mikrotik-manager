import { describe, it, expect } from 'vitest';
import { parseFilterRule, buildFilterRule } from './routeFilterRule';

describe('parseFilterRule', () => {
  it('reads a rule the fields can show, and builds it back the same', () => {
    const text = 'if (dst in 10.0.0.0/8 && protocol bgp) { set bgp-local-pref 200; accept }';
    const f = parseFilterRule(text);
    expect(f).toMatchObject({ dst: '10.0.0.0/8', protocol: 'bgp', setLocalPref: '200', action: 'accept' });
    expect(parseFilterRule(buildFilterRule(f!))).toEqual(f);
  });

  it('refuses a rule the fields can\'t show, so the editor keeps it as text (#544)', () => {
    // Ron's rule: two if-blocks setting a comment, then accept.
    const ron = 'if(dst in 0.0.0.0/0 && gw==172.16.100.1) { set comment "Egress path via LibreQoS (Primary)";}\n'
      + 'if(dst in 0.0.0.0/0 && gw==172.16.101.1) { set comment "Egress path via Non libreQoS (Secondary)";}\naccept';
    expect(parseFilterRule(ron)).toBeNull();
    expect(parseFilterRule('if (dst in 10.0.0.0/8) { set comment "x"; accept }')).toBeNull();
    expect(parseFilterRule('if (dst in 10.0.0.0/8 || protocol bgp) { accept }')).toBeNull();
  });
});
