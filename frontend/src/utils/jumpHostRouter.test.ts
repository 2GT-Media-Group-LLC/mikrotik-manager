import { describe, it, expect } from 'vitest';
import { routerChoices, routerChange } from './jumpHostRouter';

const dev = (id: number, name: string, site_id: number | null, ip_address = '10.0.0.1') => ({ id, name, site_id, ip_address });
const sites = new Map([[1, 'HQ'], [2, 'Branch']]);

describe('routerChoices', () => {
  it('groups devices by site, sites and devices by name, and marks one at the jump host address', () => {
    const groups = routerChoices(
      [dev(3, 'zeta', 1), dev(4, 'hub-chr', 1, '203.0.113.10'), dev(5, 'branch-rtr', 2), dev(6, 'loose', null)],
      sites, '203.0.113.10');
    expect(groups).toEqual([
      { label: 'Branch', options: [{ id: 5, label: 'branch-rtr' }] },
      { label: 'HQ', options: [{ id: 4, label: 'hub-chr (this address)' }, { id: 3, label: 'zeta' }] },
      { label: 'No site', options: [{ id: 6, label: 'loose' }] },
    ]);
  });

  it('marks no device when the address is blank', () => {
    expect(routerChoices([dev(4, 'hub', 1, '')], sites, ' ')).toEqual([{ label: 'HQ', options: [{ id: 4, label: 'hub' }] }]);
  });
});

describe('routerChange', () => {
  it('sends the router chosen for a new jump host, and none as null', () => {
    expect(routerChange('4', null)).toEqual({ device_id: 4 });
    expect(routerChange('', null)).toEqual({ device_id: null });
  });

  it('sends nothing on edit when it is unchanged, so one in a site this account cannot see is kept', () => {
    expect(routerChange('12', { device_id: 12 })).toEqual({});
    expect(routerChange('', { device_id: null })).toEqual({});
  });

  it('sends a new router, or null to clear it, on edit', () => {
    expect(routerChange('13', { device_id: 12 })).toEqual({ device_id: 13 });
    expect(routerChange('', { device_id: 12 })).toEqual({ device_id: null });
  });
});
