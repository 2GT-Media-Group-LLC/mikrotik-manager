/** Sorting the DHCP lease tables (Discussion #85, Stanley). */
import { addressKey, sortRows, type Sort } from './ipamSort';
import { rosDurationSeconds } from './rosDuration';

export const LEASE_COLUMNS = ['client', 'address', 'hostname', 'type', 'expires', 'status'] as const;
export type LeaseColumn = (typeof LEASE_COLUMNS)[number];
type Lease = Record<string, string>;

/** Leases by a column, as the table shows them: blanks last, ties in address order. */
export const sortLeases = (rows: Lease[], { by, dir }: Sort<LeaseColumn>): Lease[] => sortRows(rows, (l) => {
  switch (by) {
    // Hex, so compared as it is: "numeric" order would split it up.
    case 'client': return (l['mac-address'] || l['duid']) ? { exact: (l['mac-address'] || l['duid']).toLowerCase() } : null;
    case 'address': { const k = addressKey(l['address']); return k ? { exact: k } : l['address'] || null; }
    case 'hostname': return l['host-name'] || l['comment'];
    // By time left. One that says something other than a time ("never") comes after every time.
    case 'expires': return l['expires-after'] ? rosDurationSeconds(l['expires-after']) ?? Number.MAX_SAFE_INTEGER : null;
    case 'status': return l['status'];
    default: return l['dynamic'] === 'true' ? 'Dynamic' : 'Static';
  }
}, (l) => l['address'] ?? '', dir);
