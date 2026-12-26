/**
 * The "no input firewall" check, and its IPv6 side (#312). IPv6 has its own
 * filter (/ipv6/firewall/filter), so a router with a careful IPv4 input
 * chain can still leave its services open over IPv6.
 *
 * Only asked of a device that has a routable IPv6 address: every device has
 * link-local ones (fe80::/10), which aren't reachable from beyond the link,
 * so flagging those would be noise. Null when it can't be told (the IPv6
 * menus couldn't be read, say IPv6 is switched off).
 */
import { OTHER_FIELDS } from './firewallPresets';

type Row = Record<string, string>;

const isTrue = (v: string | undefined) => v === 'true' || v === 'yes';

export function hasRoutableIpv6(addresses: Row[]): boolean {
  return addresses.some((a) => {
    if (isTrue(a['disabled']) || isTrue(a['invalid'])) return false;
    const ip = (a['address'] || '').split('/')[0].toLowerCase();
    return !!ip && !/^fe[89ab]/.test(ip) && ip !== '::1';
  });
}

/**
 * Matchers a rule may have and still drop new connections in general: where
 * they come in, and "not from" a trusted address or list (#726).
 */
const GENERAL = new Set(['chain', 'action', 'in-interface', 'in-interface-list']);
const GENERAL_NOT_FROM = new Set(['src-address', 'src-address-list']);

function general(r: Row): boolean {
  return Object.entries(r).every(([k, v]) => {
    if (!v || GENERAL.has(k) || OTHER_FIELDS.has(k) || k === 'jump-target') return true;
    if (GENERAL_NOT_FROM.has(k)) return v.startsWith('!');
    // "Not established" is still every new connection; "invalid" alone is not.
    if (k === 'connection-state') return v.startsWith('!') ? !v.includes('new') : v.split(',').includes('new');
    return false;
  });
}

/**
 * What the input chain drops: 'general' when a rule there, or in a chain it
 * jumps to, drops new connections as such; 'some' when the only drops are
 * narrower (invalid packets, a blacklist, certain ports); 'none' without any.
 * "drop invalid" alone used to count as a firewall.
 */
export function inputDrops(rules: Row[]): 'general' | 'some' | 'none' {
  const on = rules.filter((r) => !isTrue(r['disabled']) && !isTrue(r['invalid']));
  let some = false;
  const seen = new Set<string>();
  const walk = (chain: string, reached: boolean): boolean => {
    if (seen.has(`${chain}:${reached}`)) return false;
    seen.add(`${chain}:${reached}`);
    return on.filter((r) => r['chain'] === chain).some((r) => {
      const wide = reached && general(r);
      if (['drop', 'reject'].includes(r['action'] ?? '')) { some = true; return wide; }
      return r['action'] === 'jump' && !!r['jump-target'] && walk(r['jump-target'], wide);
    });
  };
  return walk('input', true) ? 'general' : some ? 'some' : 'none';
}

/** What IPv6 needs flagging for: routable addresses, and an input chain that doesn't drop in general. False when it's fine. */
export function missingIpv6InputFirewall(addresses: Row[] | null, rules: Row[] | null): 'none' | 'some' | false | null {
  if (addresses === null || rules === null) return null;
  if (!hasRoutableIpv6(addresses)) return false;
  const drops = inputDrops(rules);
  return drops === 'general' ? false : drops;
}
