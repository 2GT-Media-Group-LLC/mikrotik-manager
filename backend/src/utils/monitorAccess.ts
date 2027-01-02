/**
 * What a site-scoped account may have MikroMan ping (#708). A node's address
 * is typed in by hand, so without this an operator of one site could find out
 * what answers in another. Its own sites' networks and the internet are
 * theirs to ask about; a name could be pointed anywhere later, so it isn't.
 * A client's address comes from the devices, and fleet-wide accounts manage
 * every network anyway.
 */
import { isIP } from 'net';
import { query } from '../config/database';
import { isBlockedAddress, normalizeDeviceAddress } from './deviceAddress';
import { inSubnets } from './siteSubnets';

export function addressInReach(address: string | null, networks: readonly string[]): boolean {
  if (!address) return true;
  const n = normalizeDeviceAddress(address);
  if (!n.ok || !isIP(n.address)) return false;
  return !isBlockedAddress(n.address) || inSubnets(n.address, networks);
}

/** Why this address can't be monitored in this site by a site-scoped account; null when it can. */
export async function monitorAddressRefusal(address: string | null, siteId: number | null): Promise<string | null> {
  const rows = await query<{ net: string }>(
    `SELECT a->>'address' AS net
       FROM devices d, jsonb_array_elements(CASE WHEN jsonb_typeof(d.ip_addresses_jsonb) = 'array' THEN d.ip_addresses_jsonb ELSE '[]'::jsonb END) a
      WHERE d.site_id = $1 AND a->>'address' LIKE '%/%'
      UNION SELECT unnest(lan_subnets) FROM remote_sites WHERE site_id = $1`, [siteId]);
  return addressInReach(address, rows.map((r) => r.net)) ? null
    : 'With access to some sites only, you can monitor an IP address in one of this site\'s own networks or on the internet. Ask an administrator with access to every site for anything else.';
}
