/**
 * Editing a static DHCP lease in place (#665): its address, MAC (or an IPv6
 * binding's DUID), server and comment, with one set on the lease rather than
 * remove-and-add, so it keeps its other settings. Pure, so the checks are
 * tested without a device. frontend/src/utils/dhcpLeaseEdit.ts makes the same
 * conflict checks inline in the form.
 */
import { isIP } from 'net';

type Row = Record<string, string>;
export type LeaseProtocol = 'ipv4' | 'ipv6';

export interface LeaseEdit {
  address: string;
  /** The MAC address (IPv4) or DUID (IPv6), as the device writes it. */
  client: string;
  server?: string;
  comment?: string;
}

const MAC = /^[0-9A-Fa-f]{2}([:-]?)[0-9A-Fa-f]{2}(\1[0-9A-Fa-f]{2}){4}$/;
const DUID = /^(0x)?[0-9A-Fa-f]{4,260}$/;

/** A MAC written the way RouterOS prints it: upper case, colons. */
export function normalizeMac(mac: string): string {
  const hex = mac.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  return hex.match(/.{2}/g)!.join(':');
}

const sameClient = (a: string | undefined, b: string, protocol: LeaseProtocol) =>
  !!a && (protocol === 'ipv4' ? MAC.test(a) && normalizeMac(a) === b : a.toLowerCase().replace(/^0x/, '') === b.toLowerCase().replace(/^0x/, ''));

/** The edit from a request body, checked for shape, or why not. */
export function parseLeaseEdit(body: Record<string, unknown>, protocol: LeaseProtocol): LeaseEdit | { error: string } {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const address = str(body.address);
  const raw = str(protocol === 'ipv4' ? body['mac-address'] : body.duid);
  if (protocol === 'ipv4') {
    if (isIP(address) !== 4) return { error: 'Enter an IPv4 address, like 192.168.1.50' };
    if (!MAC.test(raw)) return { error: 'Enter a MAC address, like AA:BB:CC:DD:EE:FF' };
  } else {
    const [net, len, extra] = address.split('/');
    if (extra !== undefined || isIP(net) !== 6 || (len !== undefined && !/^\d{1,3}$/.test(len)) || Number(len) > 128) {
      return { error: 'Enter an IPv6 prefix, like 2001:db8:1::/64' };
    }
    if (!DUID.test(raw)) return { error: 'Enter the client DUID in hex, like 0x000100012a3b4c5d001122334455' };
  }
  const out: LeaseEdit = { address, client: protocol === 'ipv4' ? normalizeMac(raw) : raw };
  if (body.server !== undefined) {
    const server = str(body.server);
    if (!server || server.length > 64 || /[",\\]/.test(server)) return { error: 'Not a DHCP server name' };
    out.server = server;
  }
  if (body.comment !== undefined) {
    if (typeof body.comment !== 'string' || body.comment.length > 255) return { error: 'The comment is too long' };
    out.comment = body.comment;
  }
  return out;
}

/**
 * Why the edit can't be made against the device's leases, or null. Another
 * lease on the same server may not have the address (a reservation, or a client
 * holding it now) or, if static, the same MAC/DUID.
 */
export function leaseEditConflict(leases: Row[], id: string, edit: LeaseEdit, protocol: LeaseProtocol): string | null {
  const lease = leases.find((l) => l['.id'] === id);
  if (!lease) return 'That lease is no longer on the device. Refresh the list.';
  if (lease['dynamic'] === 'true') return 'Only a static lease can be edited. Make it static first.';
  const server = edit.server ?? lease['server'] ?? 'all';
  const overlaps = (l: Row) => {
    const s = l['server'] || 'all';
    return s === server || s === 'all' || server === 'all';
  };
  for (const l of leases) {
    if (l['.id'] === id || !overlaps(l) || l['disabled'] === 'true') continue;
    const who = l['mac-address'] || l['duid'] || 'another client';
    // The client's own dynamic lease is fine: it moves to the reservation at renewal.
    if (l['dynamic'] === 'true' && sameClient(l['mac-address'] || l['duid'], edit.client, protocol)) continue;
    if (l['address'] === edit.address) {
      return l['dynamic'] === 'true'
        ? `${edit.address} is leased to ${who} right now. Pick another address, or remove that lease first.`
        : `${edit.address} is already reserved for ${who}.`;
    }
    if (l['dynamic'] !== 'true' && sameClient(l['mac-address'] || l['duid'], edit.client, protocol)) {
      return `${edit.client} already has a static lease, for ${l['address'] || 'another address'}.`;
    }
  }
  return null;
}

/** The set's parameters: only what changes. Null when nothing does. */
export function leaseEditParams(lease: Row, edit: LeaseEdit, protocol: LeaseProtocol): Row | null {
  const key = protocol === 'ipv4' ? 'mac-address' : 'duid';
  const params: Row = {};
  if (edit.address !== lease['address']) params['address'] = edit.address;
  if (!sameClient(lease[key], edit.client, protocol)) params[key] = edit.client;
  if (edit.server !== undefined && edit.server !== (lease['server'] || 'all')) params['server'] = edit.server;
  if (edit.comment !== undefined && edit.comment !== (lease['comment'] ?? '')) params['comment'] = edit.comment;
  return Object.keys(params).length ? { '.id': lease['.id'], ...params } : null;
}
