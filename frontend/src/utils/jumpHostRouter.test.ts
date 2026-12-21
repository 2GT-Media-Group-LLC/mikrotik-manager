import { describe, it, expect } from 'vitest';
import { routerChoices, routerChange, pickableRouters, keptRouterOption } from './jumpHostRouter';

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

describe('pickableRouters', () => {
  const devices = [dev(1, 'hq-rtr', 1), dev(2, 'branch-rtr', 2), dev(3, 'loose', null)];

  it('offers a fleet-wide account every device', () => {
    expect(pickableRouters(devices, undefined).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(pickableRouters(devices, null).map((d) => d.id)).toEqual([1, 2, 3]);
  });

  it('offers a site-scoped account only devices where it is an operator or admin, as the server takes', () => {
    expect(pickableRouters(devices, { 1: 'operator', 2: 'viewer' }).map((d) => d.id)).toEqual([1]);
    expect(pickableRouters(devices, { 1: 'viewer', 2: 'admin' }).map((d) => d.id)).toEqual([2]);
  });
});

describe('keptRouterOption', () => {
  const groups = routerChoices([dev(4, 'hub', 1)], sites, '');

  it('is none for a new jump host, one with no router, or one whose router is a choice', () => {
    expect(keptRouterOption(null, groups)).toBeNull();
    expect(keptRouterOption({ device_id: null, device_name: null }, groups)).toBeNull();
    expect(keptRouterOption({ device_id: 4, device_name: 'hub' }, groups)).toBeNull();
  });

  it("keeps a router the account can't see, so the select holds its value and a save leaves it", () => {
    const kept = keptRouterOption({ device_id: 12, device_name: null }, groups);
    expect(kept).toEqual({ value: '12', label: 'A device in another site' });
    expect(routerChange(kept!.value, { device_id: 12 })).toEqual({});
  });

  it('keeps a router the account only views, by its name', () => {
    const viewOnly = routerChoices(pickableRouters([dev(5, 'branch-rtr', 2)], { 2: 'viewer' }), sites, '');
    expect(keptRouterOption({ device_id: 5, device_name: 'branch-rtr' }, viewOnly)).toEqual({ value: '5', label: 'branch-rtr' });
  });

  it('keeps the router while the devices are still loading, so the value is not cleared', () => {
    const loading = routerChoices([], sites, '');
    expect(loading).toEqual([]);
    expect(keptRouterOption({ device_id: 4, device_name: 'hub' }, loading)).toEqual({ value: '4', label: 'hub' });
    expect(routerChange('4', { device_id: 4 })).toEqual({});
  });
});
