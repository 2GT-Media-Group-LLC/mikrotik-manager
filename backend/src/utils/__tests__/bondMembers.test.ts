import { bondMemberIn, bondMemberRefusal } from '../bondMembers';

describe('bondMemberIn', () => {
  const bonds = [{ name: 'Core-to-ToR', slaves: 'sfp28-11,sfp28-12' }, { name: 'empty', slaves: null }];

  it('finds a member port and names its bond', () => {
    const hit = bondMemberIn(bonds, ['sfp28-1', 'sfp28-12']);
    expect(hit).toEqual({ port: 'sfp28-12', bond: 'Core-to-ToR' });
    expect(bondMemberRefusal(hit!)).toBe('sfp28-12 is a member of bond Core-to-ToR. Set VLANs on Core-to-ToR, not on its member ports.');
  });

  it('lets the bond itself and other ports through', () => {
    expect(bondMemberIn(bonds, ['Core-to-ToR', 'sfp28-1', 'bridge'])).toBeNull();
    expect(bondMemberIn(bonds, [42, null])).toBeNull();
    expect(bondMemberIn([], ['sfp28-11'])).toBeNull();
  });
});
