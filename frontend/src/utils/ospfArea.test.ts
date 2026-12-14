import { describe, it, expect } from 'vitest';
import { areaFormProblem, rangeFormProblem, areaFormOf, rangeFormOf } from './ospfArea';

const area = { name: 'branch', area_id: '0.0.0.1', instance: '', type: 'default' as const, default_cost: '', no_summaries: false, comment: '' };
const range = { area: 'branch', prefix: '10.1.0.0/16', advertise: true, cost: '', comment: '' };

describe('OSPF area and range forms (#606)', () => {
  it('refuses what the server refuses', () => {
    expect(areaFormProblem(area)).toBeNull();
    expect(areaFormProblem({ ...area, area_id: '10' })).toBeNull();
    expect(areaFormProblem({ ...area, name: '' })).toMatch(/Name/);
    expect(areaFormProblem({ ...area, area_id: '1.2.3' })).toMatch(/Area ID/);
    expect(areaFormProblem({ ...area, area_id: '0.0.0.0', type: 'stub' })).toMatch(/backbone/);
    expect(areaFormProblem({ ...area, type: 'nssa', default_cost: 'x' })).toMatch(/Default cost/);
    expect(rangeFormProblem(range)).toBeNull();
    expect(rangeFormProblem({ ...range, area: '' })).toMatch(/area/);
    expect(rangeFormProblem({ ...range, prefix: '10.1.2.3/16' })).toMatch(/10\.1\.0\.0\/16/);
    expect(rangeFormProblem({ ...range, cost: '-3' })).toMatch(/Cost/);
  });

  it('starts an edit from what the router has', () => {
    // RouterOS 7.25 prints the flag with an empty value when it's on.
    expect(areaFormOf({ name: 'b', 'area-id': '0.0.0.2', type: 'stub', 'no-summaries': '' }).no_summaries).toBe(true);
    expect(areaFormOf({ name: 'b', 'area-id': '0.0.0.2', type: 'stub' }).no_summaries).toBe(false);
    expect(areaFormOf({ '.id': '*1', name: 'b', 'area-id': '0.0.0.2', type: 'nssa', 'no-summaries': 'true', 'default-cost': '7' }))
      .toEqual({ name: 'b', area_id: '0.0.0.2', instance: '', type: 'nssa', default_cost: '7', no_summaries: true, comment: '' });
    expect(rangeFormOf({ area: 'b', prefix: '10.0.0.0/8', advertise: 'false', cost: 'calculated' }))
      .toEqual({ area: 'b', prefix: '10.0.0.0/8', advertise: false, cost: '', comment: '' });
  });
});
