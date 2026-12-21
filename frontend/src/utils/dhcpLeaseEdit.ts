/**
 * The static lease form's inline checks (#665): what the server refuses
 * (backend/src/utils/dhcpLeaseEdit.ts), said before Save. Another lease on the
 * same server may not have the address, nor, if static, the same MAC or DUID.
 */
type Row = Record<string, string>;

const hex = (v: string) => v.replace(/^0x/i, '').replace(/[^0-9a-f]/gi, '').toLowerCase();

/** Why the address or client can't be used, or null. `id` is the lease being edited, if any. */
export function leaseConflict(leases: Row[], id: string | null, address: string, client: string, server: string): string | null {
  const a = address.trim();
  const c = hex(client.trim());
  if (!a && !c) return null;
  const overlaps = (l: Row) => {
    const s = l['server'] || 'all';
    return s === server || s === 'all' || server === 'all' || !server;
  };
  for (const l of leases) {
    if (l['.id'] === id || !overlaps(l) || l['disabled'] === 'true') continue;
    const theirs = l['mac-address'] || l['duid'] || '';
    const same = !!c && hex(theirs) === c;
    if (l['dynamic'] === 'true' && same) continue;
    if (a && l['address'] === a) {
      return l['dynamic'] === 'true'
        ? `${a} is leased to ${theirs || 'another client'} right now.`
        : `${a} is already reserved for ${theirs || 'another client'}.`;
    }
    if (l['dynamic'] !== 'true' && same) return `${client.trim()} already has a static lease, for ${l['address'] || 'another address'}.`;
  }
  return null;
}
