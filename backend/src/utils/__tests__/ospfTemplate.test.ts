import { parseOspfTemplate, templateParams, templateUnset, templateLabel } from '../ospfTemplate';
import { isPreviewableRoute } from '../changePreview';

const ok = (body: Record<string, unknown>) => {
  const t = parseOspfTemplate(body);
  if ('error' in t) throw new Error(t.error);
  return t;
};

describe('OSPF interface templates (#659)', () => {
  it('checks a template before it reaches the router', () => {
    expect(parseOspfTemplate({ interfaces: 'ether2' })).toEqual({ error: 'Choose the area' });
    expect(parseOspfTemplate({ area: 'backbone' })).toEqual({ error: expect.stringMatching(/at least one interface or network/) });
    expect(parseOspfTemplate({ area: 'backbone', interfaces: 'a"b' })).toEqual({ error: expect.stringMatching(/not an interface/) });
    expect(parseOspfTemplate({ area: 'backbone', networks: '10.0.0.0/33' })).toEqual({ error: expect.stringMatching(/not a network/) });
    expect(parseOspfTemplate({ area: 'backbone', networks: 'nope' })).toEqual({ error: expect.stringMatching(/not a network/) });
    expect(parseOspfTemplate({ area: 'backbone', interfaces: 'lo', type: 'virtual-link' })).toEqual({ error: expect.stringMatching(/Network type/) });
    expect(parseOspfTemplate({ area: 'backbone', interfaces: 'lo', cost: '0' })).toEqual({ error: expect.stringMatching(/Cost/) });
    expect(parseOspfTemplate({ area: 'backbone', interfaces: 'lo', priority: '256' })).toEqual({ error: expect.stringMatching(/Priority/) });
    expect(parseOspfTemplate({ area: 'backbone', interfaces: 'lo', comment: 'a\nb' })).toEqual({ error: expect.stringMatching(/one line/) });
  });

  it('writes a passive loopback with BFD as RouterOS 7 takes it', () => {
    const t = ok({ area: 'backbone', interfaces: ['lo', 'lo'], networks: '10.255.0.1/32, 2001:db8::/64', type: 'ptp', cost: '20', priority: '1', passive: true, use_bfd: 'yes', comment: 'router ID' });
    expect(templateParams(t, false)).toEqual({
      area: 'backbone', interfaces: 'lo', networks: '10.255.0.1/32,2001:db8::/64', type: 'ptp', cost: '20', priority: '1',
      passive: 'yes', 'use-bfd': 'yes', comment: 'router ID',
    });
    expect(templateUnset(t)).toEqual([]);
    expect(templateLabel(t)).toBe('lo, 10.255.0.1/32, 2001:db8::/64 (area backbone)');
  });

  it('puts back what an edit leaves empty: defaults for cost and priority, unsets for passive and networks', () => {
    const t = ok({ area: 'backbone', interfaces: 'ether2' });
    expect(templateParams(t, false)).toEqual({ area: 'backbone', interfaces: 'ether2', type: 'broadcast', 'use-bfd': 'no' });
    expect(templateParams(t, true)).toEqual({ area: 'backbone', interfaces: 'ether2', type: 'broadcast', 'use-bfd': 'no', cost: '1', priority: '128', comment: '' });
    expect(templateUnset(t)).toEqual(['passive', 'networks']);
    // Networks only: interfaces are cleared on edit, not left as they were.
    expect(templateParams(ok({ area: 'b', networks: '10.0.0.0/24' }), true).interfaces).toBe('');
  });

  it('is offered in Review changes', () => {
    expect(isPreviewableRoute('POST', '/api/devices/7/routing/ospf/template')).toBe(true);
    expect(isPreviewableRoute('PUT', '/api/devices/7/routing/ospf/template/*1')).toBe(true);
    expect(isPreviewableRoute('DELETE', '/api/devices/7/routing/ospf/template/*1')).toBe(true);
    expect(isPreviewableRoute('PUT', '/api/devices/7/routing/ospf/instance/*0')).toBe(true);
  });
});
