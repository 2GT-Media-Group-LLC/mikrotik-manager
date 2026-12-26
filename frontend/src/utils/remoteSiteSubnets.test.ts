import { describe, expect, it } from 'vitest';
import { checkSubnetsText, otherSites, parseSubnetsText, subnetsOverlap } from './remoteSiteSubnets';

describe('the subnets field (#711)', () => {
  it('takes networks apart by commas, spaces or lines', () => {
    expect(parseSubnetsText('')).toEqual({ subnets: [], error: null });
    expect(parseSubnetsText(' 192.168.62.0/24, 10.9.0.0/16\n172.20.0.0/16 ')).toEqual({ subnets: ['192.168.62.0/24', '10.9.0.0/16', '172.20.0.0/16'], error: null });
  });

  // The same as the server's (backend utils/__tests__/siteSubnets.test.ts).
  it.each([
    ['192.168.62.0', "isn't an IPv4 network"], ['fd00::/64', "isn't an IPv4 network"], ['192.168.62.1/24', 'Did you mean 192.168.62.0/24?'],
    ['8.8.8.0/24', "isn't a private network"], ['224.0.0.5/32', 'Site-to-site WireGuard'], ['0.0.0.0/0', "isn't a private network"],
    ['192.168.62.0/24 192.168.62.0/24', 'listed twice'], ['192.168.0.0/16 192.168.62.0/24', 'overlap'],
    [Array.from({ length: 17 }, (_, n) => `10.0.${n}.0/24`).join(' '), 'up to 16'],
  ])('refuses %s', (typed, why) => {
    expect(parseSubnetsText(typed).error).toContain(why);
  });

  it('says what a network overlaps on the hub', () => {
    const around = { hubName: 'core', tunnel: '10.255.0.1/24', hubNetworks: ['10.255.0.1/24', '192.168.0.1/24'], sites: [{ name: 'Lyon', subnets: ['192.168.88.0/24'] }] };
    expect(checkSubnetsText('192.168.62.0/24', around)).toEqual({ subnets: ['192.168.62.0/24'], error: null });
    expect(checkSubnetsText('10.255.0.0/16', around).error).toContain('overlaps the tunnel subnet 10.255.0.0/24');
    expect(checkSubnetsText('192.168.0.0/24', around).error).toContain('a network core is on itself');
    expect(checkSubnetsText('192.168.88.0/24', around).error).toContain("two sites with the same LAN can't both be reached this way");
  });

  it("leaves out the site itself, other hubs' sites and expired ones", () => {
    const s = (id: number, hub: number, expired: string | null = null) => ({ id, name: `s${id}`, hub_device_id: hub, subnets: [`10.${id}.0.0/16`], expired_at: expired });
    expect(otherSites([s(1, 3), s(2, 3), s(3, 4), s(4, 3, 'x')], 3, 1)).toEqual([{ name: 's2', subnets: ['10.2.0.0/16'] }]);
  });

  it('knows an overlap either way round', () => {
    expect(subnetsOverlap('10.1.0.0/16', '10.0.0.0/8')).toBe(true);
    expect(subnetsOverlap('10.0.0.0/8', '10.1.0.0/16')).toBe(true);
    expect(subnetsOverlap('10.1.0.0/16', '10.2.0.0/16')).toBe(false);
  });
});
