/**
 * IPAM's database side: keeping MTM's copy of routers' static DHCP leases,
 * and putting subnets together from routers, SNMP gateways and hand-added
 * rows. The address logic itself is in utils/ipam.ts.
 */
import { query } from '../config/database';
import { networkOf, vlanFromInterface, type DiscoveredNet } from '../utils/ipam';
import { ipToInt } from '../utils/ipv4Renumber';
import { network6 } from '../utils/ipam6';

const isStatic = (l: Record<string, string>) => l['dynamic'] === 'false' || l['dynamic'] === 'no';

/**
 * Keep MTM's copy of a router's static DHCP leases (the client poll's lease
 * read, so no extra call). A new static lease becomes a reservation; one that
 * already is gets the router's current MAC and name beside MTM's, so a change
 * on the router shows as a difference; one the router no longer has stays,
 * marked as gone from the router. MTM's own reservations aren't touched.
 */
export async function syncDhcpReservations(deviceId: number, siteId: number | null, leases: Record<string, string>[]): Promise<void> {
  const statics = leases.filter((l) => isStatic(l) && ipToInt(l['address'] ?? '') !== null);
  const addrs = statics.map((l) => l['address']);
  for (const l of statics) {
    const mac = (l['mac-address'] ?? '').toLowerCase() || null;
    const name = (l['comment'] || l['host-name'] || '').slice(0, 120) || null;
    await query(
      `INSERT INTO ipam_reservations (site_id, address, mac, name, source, device_id, dhcp_server, on_router, router_mac, router_name, seen_at)
       VALUES ($1, $2, $3, $4, 'dhcp', $5, $6, TRUE, $3, $4, NOW())
       ON CONFLICT (COALESCE(site_id, 0), address) DO UPDATE SET
         device_id = EXCLUDED.device_id, dhcp_server = EXCLUDED.dhcp_server, on_router = TRUE,
         router_mac = EXCLUDED.router_mac, router_name = EXCLUDED.router_name, seen_at = NOW(),
         -- A reservation made in MTM that the router now also has becomes a DHCP one.
         source = CASE WHEN ipam_reservations.source = 'mtm' AND ipam_reservations.mac IS NOT DISTINCT FROM EXCLUDED.router_mac
                       THEN 'dhcp' ELSE ipam_reservations.source END,
         updated_at = NOW()`,
      [siteId, l['address'], mac, name, deviceId, (l['server'] ?? '').slice(0, 64) || null]);
  }
  await query(
    `UPDATE ipam_reservations SET on_router = FALSE, updated_at = NOW()
      WHERE device_id = $1 AND source = 'dhcp' AND on_router AND NOT (host(address) = ANY($2::text[]))`,
    [deviceId, addrs]);
}

/** Subnets from managed routers' own interface addresses. */
export async function routerNetworks(siteFilter: string | null): Promise<DiscoveredNet[]> {
  const rows = await query<{ site_id: number | null; name: string; ips: { address: string; interface?: string; disabled?: boolean | string }[] | null }>(
    `SELECT d.site_id, d.name, d.ip_addresses_jsonb AS ips FROM devices d WHERE d.ip_addresses_jsonb IS NOT NULL ${siteFilter ? `AND ${siteFilter}` : ''}`);
  const out: DiscoveredNet[] = [];
  for (const r of rows) {
    for (const a of r.ips ?? []) {
      if (a.disabled === true || a.disabled === 'true') continue;
      const net = networkOf(a.address ?? '');
      if (!net) continue;
      out.push({ siteId: r.site_id, cidr: net.cidr, gateway: net.gateway, vlanId: vlanFromInterface(a.interface), source: 'router', via: r.name, iface: a.interface ?? null });
    }
  }
  return out;
}

/** Subnets SNMP gateways report (any brand). */
export async function snmpNetworks(siteIds: number[] | null): Promise<DiscoveredNet[]> {
  const rows = await query<{ site_id: number; name: string | null; address: string; cidr: string; gateway: string | null; iface: string | null; vlan_id: number | null }>(
    `SELECT s.site_id, s.name, s.address, g.cidr::text AS cidr, host(g.gateway) AS gateway, g.iface, g.vlan_id
       FROM gateway_networks g JOIN client_ip_sources s ON s.id = g.source_id
      WHERE s.enabled ${siteIds ? 'AND s.site_id = ANY($1::int[])' : ''}`, siteIds ? [siteIds] : []);
  return rows.map((r) => ({
    siteId: r.site_id, cidr: r.cidr, gateway: r.gateway, vlanId: r.vlan_id, source: 'snmp' as const,
    via: r.name || r.address, iface: r.iface,
  }));
}

/**
 * Keep the IPv6 neighbours one router or SNMP gateway sees now (address and
 * MAC, link-local left out by the caller). Rows it no longer reports age out
 * after a day, so a client that went quiet a minute ago still shows.
 */
export async function storeNeighbors6(
  from: { deviceId: number } | { sourceId: number }, siteId: number | null,
  rows: { ip: string; mac: string; iface?: string | null }[],
): Promise<void> {
  const deviceId = 'deviceId' in from ? from.deviceId : null;
  const sourceId = 'sourceId' in from ? from.sourceId : null;
  for (const r of rows.slice(0, 5000)) {
    await query(
      `INSERT INTO ipv6_neighbors (site_id, address, mac, device_id, source_id, iface, seen_at) VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (COALESCE(device_id, 0), COALESCE(source_id, 0), address, mac) DO UPDATE SET seen_at = NOW(), site_id = EXCLUDED.site_id, iface = EXCLUDED.iface`,
      [siteId, r.ip, r.mac.toLowerCase(), deviceId, sourceId, r.iface ? r.iface.slice(0, 64) : null]);
  }
  await query(`DELETE FROM ipv6_neighbors WHERE seen_at < NOW() - INTERVAL '1 day'`);
}

/** IPv6 subnets from managed routers' own IPv6 addresses. */
export async function routerNetworks6(siteFilter: string | null): Promise<DiscoveredNet[]> {
  const rows = await query<{ site_id: number | null; name: string; ips: { address: string; interface?: string }[] | null }>(
    `SELECT d.site_id, d.name, d.ipv6_addresses_jsonb AS ips FROM devices d WHERE d.ipv6_addresses_jsonb IS NOT NULL ${siteFilter ? `AND ${siteFilter}` : ''}`);
  const out: DiscoveredNet[] = [];
  for (const r of rows) {
    for (const a of r.ips ?? []) {
      const net = network6(a.address ?? '');
      if (!net) continue;
      out.push({ siteId: r.site_id, cidr: net.cidr, gateway: net.gateway, vlanId: vlanFromInterface(a.interface), source: 'router', via: r.name, iface: a.interface ?? null });
    }
  }
  return out;
}
