import { describe, expect, it } from 'vitest';
import { dynamicVlanSource } from './bridgeVlanSource';

describe('dynamicVlanSource (#579)', () => {
  it('names MVRP for a VLAN MVRP added', () => {
    expect(dynamicVlanSource({ config_json: { dynamic: 'true', comment: 'added by mvrp', 'vlan-ids': '30' } }))
      .toEqual({ label: 'MVRP', only: true });
  });

  it('names PVID for one RouterOS added for a port PVID', () => {
    expect(dynamicVlanSource({ config_json: { dynamic: 'true', comment: 'added by pvid' } }))
      .toEqual({ label: 'PVID', only: true });
  });

  it('says a static VLAN with a dynamic row beside it is not only dynamic', () => {
    expect(dynamicVlanSource({ config_json: [
      { dynamic: 'false', untagged: 'bridge' },
      { dynamic: 'true', comment: 'added by pvid', untagged: 'ether2' },
    ] })).toEqual({ label: 'PVID', only: false });
  });

  it('is null for a static VLAN, and copes with no comment or no data', () => {
    expect(dynamicVlanSource({ config_json: { dynamic: 'false' } })).toBeNull();
    expect(dynamicVlanSource({ config_json: null })).toBeNull();
    expect(dynamicVlanSource({ config_json: { dynamic: 'yes' } })).toEqual({ label: 'RouterOS', only: true });
  });
});
