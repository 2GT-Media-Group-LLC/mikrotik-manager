import { columnStore, type ColumnDef, type ColumnPrefs } from './columnPrefs';
import { LEASE_COLUMNS, type LeaseColumn } from './leaseSort';

/** The DHCP lease tables' columns, and which are hidden in this browser: one choice for IPv4 and IPv6 (Discussion #85, Stanley). */
const LABELS: Record<LeaseColumn, string> = {
  client: 'MAC / DUID', address: 'Address', hostname: 'Hostname', type: 'Type', expires: 'Expires After', status: 'Status',
};
export const LEASE_TABLE_COLUMNS: ColumnDef<LeaseColumn>[] =
  LEASE_COLUMNS.map((id) => ({ id, label: LABELS[id], width: null, fixed: id === 'client' }));

export type LeaseColumnPrefs = ColumnPrefs<LeaseColumn>;
const store = columnStore('dhcp-leases.columns', LEASE_TABLE_COLUMNS);
export const loadLeaseColumnPrefs = store.load;
export const saveLeaseColumnPrefs = store.save;
export const parseLeaseColumnPrefs = store.parse;
export const visibleLeaseColumns = store.visible;
