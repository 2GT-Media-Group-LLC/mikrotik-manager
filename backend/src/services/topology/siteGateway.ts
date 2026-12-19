/**
 * A site's SNMP gateway (Devices → Gateways) as the way out to the internet,
 * for the client's connection path and the topology map.
 *
 * The gateway isn't managed, so it is found on the map where discovery heard
 * it: a neighbour whose address is one of the gateway's own (the address it's
 * polled at, or one of its networks' gateway addresses), or whose name is the
 * gateway's SNMP system name. The WAN is the interface the gateway reports a
 * public address on (IP-MIB, stored in gateway_networks); a gateway behind an
 * ISP modem or CGNAT has none, and then the internet is shown without one.
 * The ISP is whoever owns that address, from the IP-to-ASN database the
 * traffic pages use (utils/asnDatabase): looked up here, nothing is sent out.
 */
import { query } from '../../config/database';
import { isLocalAddress } from '../netflow/attribution';
import { lookupAsn } from '../../utils/asnDatabase';
import type { SnmpRole } from '../clientIpSources';

export interface GatewayWan {
  /** The gateway's interface, as IF-MIB names it. */
  iface: string | null;
  /** The public address on it. */
  address: string;
  /** Up by the gateway's last status read; null when it isn't known. */
  up: boolean | null;
  speedMbps: number | null;
  /** Who the address belongs to, from the IP-to-ASN database: the ISP. Null until it's loaded, or unknown. */
  isp: { asn: number; org: string; country: string | null } | null;
}

export interface SiteGateway {
  /** The client IP source (one per site; a gateway serving several sites has one in each). */
  sourceId: number;
  siteId: number;
  name: string;
  address: string;
  sysName: string | null;
  /** Every address the gateway answers on, lower-case: polled at, and its networks' gateways. */
  ownAddresses: Set<string>;
  wan: GatewayWan[];
  /** Its last status read worked. */
  ok: boolean;
  /** What it is (#607): only a gateway is a way out. */
  role: SnmpRole;
  /**
   * No other SNMP device in its site reports the same system name: only then
   * is the name enough to know it by (#607: every Grandstream AP is "Grandstream").
   */
  nameUnique: boolean;
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

interface Row {
  id: number; site_id: number; name: string | null; address: string; last_error: string | null; enabled: boolean; role?: SnmpRole;
  status: { system?: { name?: string | null }; interfaces?: { name: string; up: boolean; speedMbps: number | null }[] } | null;
  nets: { cidr: string; gateway: string | null; iface: string | null }[] | null;
}

/** The SNMP gateways of these sites (null: every site): the ways out. */
export async function siteGateways(siteIds: number[] | null): Promise<SiteGateway[]> {
  return (await siteSnmpDevices(siteIds)).filter((g) => g.role === 'gateway');
}

/** Every SNMP device of these sites (null: every site), whatever its role: for the map. */
export async function siteSnmpDevices(siteIds: number[] | null): Promise<SiteGateway[]> {
  const rows = await query<Row>(
    `SELECT s.id, s.site_id, s.name, s.address, s.last_error, s.enabled, s.role,
            (SELECT gs.status FROM gateway_status gs JOIN client_ip_sources o ON o.id = gs.source_id
              WHERE lower(o.address) = lower(s.address) ORDER BY gs.read_at DESC LIMIT 1) AS status,
            (SELECT json_agg(json_build_object('cidr', n.cidr::text, 'gateway', host(n.gateway), 'iface', n.iface))
               FROM gateway_networks n JOIN client_ip_sources o ON o.id = n.source_id
              WHERE lower(o.address) = lower(s.address)) AS nets
       FROM client_ip_sources s
      WHERE s.enabled ${siteIds ? 'AND s.site_id = ANY($1::int[])' : ''}
      ORDER BY s.id`, siteIds ? [siteIds] : []).catch(() => [] as Row[]);
  return withUniqueNames(rows.map((r) => gatewayOf(r)));
}

/**
 * One entry per device for the map: the same device added as an SNMP device
 * in two sites (a gateway serving both) is polled at one address, and drawn
 * twice in the all-sites view, the second copy on its own, linked to nothing.
 * The first source (lowest id) stands for it.
 */
export function onePerDevice(list: SiteGateway[]): SiteGateway[] {
  const seen = new Set<string>();
  return list.filter((g) => {
    const k = norm(g.address);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Marks the devices whose system name another device in the same site shares (another address). */
export function withUniqueNames(list: SiteGateway[]): SiteGateway[] {
  const addresses = new Map<string, Set<string>>();
  for (const g of list) {
    if (!g.sysName) continue;
    const k = `${g.siteId}|${norm(g.sysName)}`;
    addresses.set(k, (addresses.get(k) ?? new Set()).add(norm(g.address)));
  }
  return list.map((g) => ({ ...g, nameUnique: !g.sysName || (addresses.get(`${g.siteId}|${norm(g.sysName)}`)?.size ?? 0) <= 1 }));
}

/** One source row as a gateway: exported for tests. */
export function gatewayOf(r: Row): SiteGateway {
  const ifaces = r.status?.interfaces ?? [];
  const own = new Set<string>([norm(r.address)]);
  const wan: GatewayWan[] = [];
  const seen = new Set<string>();
  for (const n of r.nets ?? []) {
    if (!n.gateway) continue;
    own.add(norm(n.gateway));
    if (isLocalAddress(n.gateway) || seen.has(n.gateway)) continue;
    seen.add(n.gateway);
    const i = ifaces.find((x) => n.iface && x.name === n.iface);
    const a = lookupAsn(n.gateway);
    wan.push({
      iface: n.iface, address: n.gateway, up: i ? !!i.up : null, speedMbps: i?.speedMbps ?? null,
      isp: a ? { asn: a.asn, org: a.org, country: a.country || null } : null,
    });
  }
  const sysName = r.status?.system?.name?.trim() || null;
  return {
    sourceId: Number(r.id), siteId: Number(r.site_id), name: r.name?.trim() || sysName || r.address, address: r.address,
    sysName, ownAddresses: own, wan, ok: !r.last_error, role: r.role ?? 'gateway', nameUnique: true,
  };
}

/**
 * Whether a neighbour discovery heard (by address and name) is this device:
 * by address, or by its system name when no other device in its site shares it.
 */
export function isGatewayNeighbour(g: SiteGateway, n: { address?: string | null; name?: string | null }): boolean {
  if (n.address && g.ownAddresses.has(norm(n.address))) return true;
  return !!g.sysName && g.nameUnique && norm(n.name) === norm(g.sysName);
}
