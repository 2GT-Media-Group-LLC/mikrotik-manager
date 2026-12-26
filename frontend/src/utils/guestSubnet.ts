/** An IPv4 address, each part 0 to 255. */
const isIPv4 = (s: string) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((p) => Number(p) <= 255 && String(Number(p)) === p);

const num = (ip: string) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);

/**
 * Why a guest network's gateway and pool can't be used, or null. The server
 * checks the same (backend/src/utils/guestSubnet.ts); keep the two in step.
 */
export function guestSubnetError(gatewayCidr: string, poolRange: string): { field: 'gatewayCidr' | 'poolRange'; error: string } | null {
  const [gw, prefixText, more] = (gatewayCidr ?? '').split('/');
  const prefix = Number(prefixText);
  if (more !== undefined || !isIPv4(gw) || !/^\d{1,2}$/.test(prefixText ?? '') || prefix < 8 || prefix > 30) {
    return { field: 'gatewayCidr', error: 'The gateway must be an address with its prefix, /8 to /30, like 10.5.50.1/24.' };
  }
  const [from, to, extra] = (poolRange ?? '').split('-');
  if (extra !== undefined || !isIPv4(from) || !isIPv4(to ?? '')) {
    return { field: 'poolRange', error: 'The pool must be two addresses, like 10.5.50.10-10.5.50.254.' };
  }
  const size = 2 ** (32 - prefix);
  const net = Math.floor(num(gw) / size) * size;
  const [a, b] = [num(from), num(to)];
  if (a > b) return { field: 'poolRange', error: 'The pool starts after it ends.' };
  if (a <= net || b >= net + size - 1) return { field: 'poolRange', error: `The pool must be inside the gateway's network, ${gw}/${prefix}.` };
  return null;
}
