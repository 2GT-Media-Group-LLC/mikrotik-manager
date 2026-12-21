import { describe, expect, it } from 'vitest';
import { templateFormProblem, instanceFormProblem, templateFormOf, instanceFormOf, templatesFor, type TemplateForm } from './ospfTemplate';

const form = (patch: Partial<TemplateForm> = {}): TemplateForm => ({
  area: 'backbone', interfaces: ['ether2'], networks: '', type: 'broadcast', cost: '', priority: '', passive: false, use_bfd: false, comment: '', ...patch,
});

describe('OSPF template and instance forms (#659)', () => {
  it('flags what the server would refuse', () => {
    expect(templateFormProblem(form())).toBeNull();
    expect(templateFormProblem(form({ area: '' }))).toMatch(/area/);
    expect(templateFormProblem(form({ interfaces: [] }))).toMatch(/at least one/);
    expect(templateFormProblem(form({ interfaces: [], networks: '10.0.0.0/24, 2001:db8::/64' }))).toBeNull();
    expect(templateFormProblem(form({ networks: '10.0.0.0/33' }))).toMatch(/not a network/);
    expect(templateFormProblem(form({ cost: '0' }))).toMatch(/Cost/);
    expect(templateFormProblem(form({ priority: '300' }))).toMatch(/Priority/);
    expect(instanceFormProblem({ name: 'v2', router_id: '10.0.0.1', originate_default: 'never', in_filter_chain: 'ospf-in', out_filter_chain: '', redistribute: [] })).toBeNull();
    expect(instanceFormProblem({ name: 'v2', router_id: '10.0.0', originate_default: 'never', in_filter_chain: '', out_filter_chain: '', redistribute: [] })).toMatch(/Router ID/);
    expect(instanceFormProblem({ name: 'v2', router_id: '', originate_default: 'never', in_filter_chain: 'a b', out_filter_chain: '', redistribute: [] })).toMatch(/In filter/);
  });

  it('starts an edit from what RouterOS printed, defaults shown as empty', () => {
    expect(templateFormOf({ area: 'backbone', interfaces: 'lo,ether2', networks: '10.255.0.1/32', type: 'ptp', cost: '1', priority: '128', passive: '', 'use-bfd': 'true' }))
      .toEqual({ area: 'backbone', interfaces: ['lo', 'ether2'], networks: '10.255.0.1/32', type: 'ptp', cost: '', priority: '', passive: true, use_bfd: true, comment: '' });
    // A router ID that names a /routing/id entry ("main") is RouterOS's own choice: empty.
    expect(instanceFormOf({ name: 'v2', 'router-id': 'main', redistribute: 'connected,static' }))
      .toEqual({ name: 'v2', router_id: '', originate_default: 'never', in_filter_chain: '', out_filter_chain: '', redistribute: ['connected', 'static'] });
    expect(templatesFor([{ interfaces: 'lo' }, { interfaces: 'ether2,lo2' }], 'lo')).toHaveLength(1);
  });
});
