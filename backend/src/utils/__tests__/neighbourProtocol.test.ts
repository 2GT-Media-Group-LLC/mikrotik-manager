import { neighbourProtocol } from '../neighbourProtocol';

describe('neighbourProtocol', () => {
  it('ranks the v7 discovered-by list', () => {
    expect(neighbourProtocol({ 'discovered-by': 'mndp,lldp' })).toEqual({ linkType: 'lldp', stored: 'mndp,lldp' });
    expect(neighbourProtocol({ 'discovered-by': 'cdp,mndp' })).toEqual({ linkType: 'cdp', stored: 'cdp,mndp' });
    expect(neighbourProtocol({ 'discovered-by': 'MNDP' })).toEqual({ linkType: 'mndp', stored: 'mndp' });
  });

  it('keeps v7 entries as reported even with caps filled', () => {
    expect(neighbourProtocol({ 'discovered-by': 'mndp', 'system-caps': 'bridge,router' }).linkType).toBe('mndp');
  });

  it('counts a v6 entry with system caps or description as LLDP (D507)', () => {
    expect(neighbourProtocol({ 'system-caps': 'router' })).toEqual({ linkType: 'lldp', stored: 'lldp' });
    expect(neighbourProtocol({ 'system-caps': '', 'system-description': 'MikroTik RouterOS 6.49.18' }).linkType).toBe('lldp');
  });

  it('leaves a v6 MNDP-only entry as MNDP', () => {
    expect(neighbourProtocol({ 'system-caps': '', 'identity': 'cpe1' })).toEqual({ linkType: 'mndp', stored: null });
    expect(neighbourProtocol({})).toEqual({ linkType: 'mndp', stored: null });
  });
});
