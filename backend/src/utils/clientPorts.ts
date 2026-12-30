/**
 * Where a client really is, and which way a device goes up (#363).
 *
 * A MAC has one `clients` row per device that learned it. On a switched
 * network every switch between the client and the router learns it, most of
 * them on an uplink, and picking the most recently polled row put the client
 * on a core switch's bond. These SQL fragments rank the sightings so the
 * switch that sees the client on an edge port wins.
 */

/**
 * The `clients` table as a FROM item, use as `FROM ${CLIENT_SIGHTINGS} c`,
 * with a wireless sighting on a CAPsMAN controller's copy of a CAP radio
 * moved to the CAP (#365).
 *
 * With traffic processed on the controller, the registration table is the
 * controller's: a client on the CAP is listed against the controller's name
 * for the CAP radio ("WAP-5Ghz"), and was shown on the controller, with the
 * CAP as its way up. capsman_radios knows which CAP that radio lives on. A
 * client on the radio itself moves to the CAP's interface for it; one on a
 * virtual AP (a guest SSID whose master is the radio) moves to the CAP and
 * keeps the controller's interface name, since the CAP's isn't known.
 *
 * Every `clients` column, plus `reported_by_device_id` (the device that
 * reported the sighting, which a disconnect has to go to) and `capsman_ssid`
 * (the SSID of the controller interface it was on; the CAP holds none).
 * A CAP that isn't a managed device leaves the sighting on the controller.
 */
export const CLIENT_SIGHTINGS = `(
  SELECT r.*, c0.device_id AS reported_by_device_id, cap.ssid AS capsman_ssid
    FROM clients c0
    LEFT JOIN LATERAL (
      SELECT cr.matched_device_id AS device_id,
             CASE WHEN cr.interface_name = c0.interface_name
                  THEN COALESCE(capwi.name, c0.interface_name)
                  ELSE c0.interface_name END AS interface_name,
             COALESCE(mwi.ssid, cr.ssid) AS ssid
        FROM capsman_radios cr
        LEFT JOIN wireless_interfaces mwi
          ON mwi.device_id = c0.device_id AND mwi.name = c0.interface_name
        LEFT JOIN wireless_interfaces capwi
          ON capwi.device_id = cr.matched_device_id AND capwi.radio_mac = cr.radio_mac
         AND COALESCE(capwi.config_json->>'master-interface', '') = ''
       WHERE c0.client_type = 'wireless'
         AND cr.controller_device_id = c0.device_id
         AND cr.local = false
         AND cr.matched_device_id IS NOT NULL
         AND cr.matched_device_id <> c0.device_id
         AND (cr.interface_name = c0.interface_name
              OR cr.interface_name = mwi.config_json->>'master-interface')
       ORDER BY (cr.interface_name = c0.interface_name) DESC, capwi.id
       LIMIT 1
    ) cap ON TRUE
    CROSS JOIN LATERAL jsonb_populate_record(c0, CASE WHEN cap.device_id IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('device_id', cap.device_id, 'interface_name', cap.interface_name) END) r
)`;

/** A bond's member ports, as a text[] from the `interfaces` row aliased `alias`. */
const BOND_MEMBERS = (alias: string) =>
  `string_to_array(replace(COALESCE(${alias}.config_json->>'slaves', ''), ' ', ''), ',')`;

/**
 * `infra_ports(device_id, port)`: ports that face another managed device,
 * from the discovered neighbour links, for use in a WITH clause.
 *
 * A link counts when its neighbour is a managed device: matched by the
 * topology (to_device_id), or by address or identity where the topology left
 * it unmatched because several neighbours share the port (an unmanaged switch
 * in between). Neighbours that aren't managed (an unmanaged AP, a phone)
 * don't count, so clients behind them still land on the port they use.
 *
 * Both ends of a link are included, since each device names its own port.
 * RouterOS names a bridged port by its path ("bridge/Po1/sfp-sfpplus1"), so
 * the name is split and each part counts; a bridge's own name is excluded
 * where the rank is used (CLIENT_PORT_RANK), because traffic heard on the
 * bridge isn't on any one port.
 *
 * MATERIALIZED so it's worked out once. Postgres folds a CTE used once into
 * the query, and where it guessed the list to be long (many VLAN interfaces
 * share their device's MAC) it worked the whole list out again for every
 * sighting: a site with three switches and 6,000 clients took over 25 seconds (#697).
 *
 * DISTINCT on the ports learned from a neighbour's MAC, so Postgres estimates
 * the list by its ports and not by the clients behind them. Too long a guess
 * and CLIENT_PORT_RANK reads the whole list for every sighting instead of
 * looking it up.
 */
export const INFRA_PORTS_CTE = `infra_ports AS MATERIALIZED (
  WITH link_ports AS (
    SELECT tl.from_device_id AS device_id, p AS port
      FROM topology_links tl, unnest(string_to_array(tl.from_interface, '/')) AS p
     WHERE tl.to_device_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM devices nd
                    WHERE nd.id <> tl.from_device_id
                      AND (nd.ip_address = tl.neighbor_address OR nd.name = tl.neighbor_identity))
    UNION
    SELECT nd.id, p
      FROM topology_links tl
      JOIN devices nd ON nd.id = tl.to_device_id
                      OR (tl.to_device_id IS NULL AND (nd.ip_address = tl.neighbor_address OR nd.name = tl.neighbor_identity))
      CROSS JOIN LATERAL unnest(string_to_array(tl.to_interface, '/')) AS p
     WHERE nd.id <> tl.from_device_id
  )
  SELECT device_id, port FROM link_ports
  UNION
  -- The port a device learned a linked managed neighbour's MAC on (#646).
  -- Two switches whose trunk admits only tagged frames hear each other's
  -- discovery on their management VLAN interface, so the link reads
  -- "VLAN10 ↔ VLAN10" and names no port; the trunk port then looked like an
  -- access port, and every switch along the chain claimed the clients behind it.
  SELECT DISTINCT hc.device_id, hc.interface_name
    FROM clients hc
    JOIN interfaces ni ON UPPER(ni.mac_address) = UPPER(hc.mac_address) AND ni.device_id <> hc.device_id
   WHERE hc.interface_name IS NOT NULL AND COALESCE(hc.client_type, '') <> 'wireless'
     AND EXISTS (SELECT 1 FROM topology_links nl
                  WHERE (nl.from_device_id = hc.device_id AND nl.to_device_id = ni.device_id)
                     OR (nl.from_device_id = ni.device_id AND nl.to_device_id = hc.device_id))
  UNION
  -- The bond a link's member port belongs to: LLDP names the member
  -- (sfp-sfpplus1), the bridge host table the bond (Po1).
  SELECT bi.device_id, bi.name
    FROM interfaces bi
    JOIN link_ports lp ON lp.device_id = bi.device_id
   WHERE bi.type = 'bond'
     AND lp.port = ANY(${BOND_MEMBERS('bi')})
)`;

/**
 * How good a sighting `c` is, lower being better, for an ORDER BY: 0 on a
 * bridge port that faces no managed device (an edge port, where the client
 * is plugged in), 1 anywhere else (an address learned on a router's bridge
 * or VLAN interface), 2 on a port facing another managed device (an uplink,
 * bond or peer link). Needs INFRA_PORTS_CTE in the query's WITH clause.
 */
export const CLIENT_PORT_RANK = `(CASE
    WHEN (c.device_id, c.interface_name::text) IN (SELECT ip.device_id, ip.port FROM infra_ports ip)
     AND NOT EXISTS (SELECT 1 FROM bridge_vlan_entries bb WHERE bb.device_id = c.device_id AND bb.bridge = c.interface_name)
      THEN 2
    WHEN EXISTS (SELECT 1 FROM bridge_vlan_entries b WHERE b.device_id = c.device_id AND b.port = c.interface_name)
      THEN 0
    ELSE 1
  END)`;

/** Router, then switch, then anything else (a neighbour the manager doesn't manage too). */
export const deviceTier = (alias: string) => `CASE ${alias}.device_type WHEN 'router' THEN 0 WHEN 'switch' THEN 1 ELSE 2 END`;

/**
 * Seen on a port that leads up from its device: the spanning-tree root port,
 * or a link to a managed device a tier above (an access point's port to a
 * switch, a switch's to a router). The client is somewhere above that device,
 * not below it, so another sighting says better where it is. The tier rule
 * covers a bridge that hears no BPDUs and calls itself root, whose uplink
 * spanning tree doesn't mark.
 *
 * The links are looked up with IN, whose list is worked out once. As an EXISTS
 * on the client's own port it was joined again for every sighting, and
 * Postgres went through all the devices each time.
 */
const LEADS_UP = `(EXISTS (SELECT 1 FROM device_bridges sb WHERE sb.device_id = c.device_id
      AND COALESCE(sb.protocol_mode, 'none') <> 'none' AND sb.root_port = c.interface_name)
    OR COALESCE((c.device_id, c.interface_name) IN (
      SELECT ul.from_device_id, ul.from_interface
        FROM topology_links ul
        JOIN devices ud ON ud.id = ul.to_device_id
        JOIN devices cd ON cd.id = ul.from_device_id
       WHERE ${deviceTier('ud')} < ${deviceTier('cd')}), FALSE))`;

/**
 * How far down its spanning tree the device sits (its cost to the root). A
 * client seen only on uplinks, behind equipment the manager doesn't manage,
 * is nearest the deepest device that sees it on a port leading down.
 *
 * One map of every device's depth, read once: a subquery naming the client's
 * device runs again for each sighting, and with 300 devices and 60,000
 * clients that alone took seconds.
 */
const TREE_DEPTH = `COALESCE(((SELECT jsonb_object_agg(t.device_id, t.cost) FROM (
      SELECT sb.device_id, MAX(sb.root_path_cost) AS cost FROM device_bridges sb
       WHERE COALESCE(sb.protocol_mode, 'none') <> 'none' GROUP BY sb.device_id) t) ->> c.device_id::text)::int, 0)`;

/**
 * An old sighting on a device that's off itself, of a client another device
 * sees now (#703): it isn't there any more. While no device sees it, where it
 * was last still says the most, as when its whole switch lost power.
 */
const LEFT_WITH_DEVICE = `(NOT COALESCE(c.active, FALSE)
    AND c.device_id IN (SELECT gd.id FROM devices gd WHERE gd.status IN ('offline', 'disabled'))
    AND EXISTS (SELECT 1 FROM clients la WHERE la.mac_address = c.mac_address AND la.active))`;

/**
 * Heard now on a port of its own: a physical port or bond that faces no
 * managed device and doesn't lead up. The client is there, whatever port it
 * was on earlier today (#703: a laptop moved to another switch stayed on the
 * old one, where that switch was deeper in the tree).
 */
const LIVE_ON_PORT = `COALESCE(c.active AND c.client_type <> 'wireless'
    AND (c.device_id, c.interface_name::text) IN (SELECT pi.device_id, pi.name::text FROM interfaces pi WHERE pi.type IN ('ether', 'bond'))
    AND (c.device_id, c.interface_name::text) NOT IN (SELECT ip.device_id, ip.port FROM infra_ports ip WHERE ip.port IS NOT NULL)
    AND NOT ${LEADS_UP}, FALSE)`;

/**
 * The sighting that says where a client is, best first. Columns of `clients c`.
 *
 * Current sightings (live, or seen in the last day by a device that isn't off
 * itself) first. Then a live AP registration, since the AP knows a wireless
 * client best, then a port that hears it now. Then the edge port before an uplink (#363); among uplinks, one leading down before one leading
 * up, and the device deepest in the tree first. Then live before stale,
 * then the latest.
 *
 * Live isn't first: overnight a switch's host table forgets a quiet PC while
 * the router's ARP table still lists it, and the router's VLAN interface won
 * over the switch port the PC is on (#363). Whether the client is online is a
 * separate question, answered from all its sightings (CLIENT_MAC_WINDOW).
 */
export const CLIENT_SIGHTING_ORDER =
  `(c.active OR (c.last_seen > NOW() - INTERVAL '24 hours' AND NOT ${LEFT_WITH_DEVICE})) DESC, ` +
  `(c.active AND c.client_type = 'wireless') DESC, ${LIVE_ON_PORT} DESC, ` +
  `${CLIENT_PORT_RANK} ASC, ${LEADS_UP} ASC, ${TREE_DEPTH} DESC, c.active DESC, c.last_seen DESC NULLS LAST`;

/**
 * CLIENT_SIGHTING_ORDER for one client's own page (#712): once it's offline,
 * the access point it was last on comes first. A router's ARP or a switch's
 * host entry lasts longer than the registration, so the page of a phone that
 * had left called it wired and lost its roaming history. Only when the Wi-Fi
 * sighting is within a day of the last of any kind. Needs the `mac` window.
 */
export const CLIENT_PAGE_ORDER =
  `CASE WHEN NOT bool_or(COALESCE(c.active, FALSE)) OVER mac
          AND c.wifi_seen_at > MAX(c.last_seen) OVER mac - INTERVAL '24 hours' THEN c.wifi_seen_at END DESC NULLS LAST, `
  + CLIENT_SIGHTING_ORDER;

/**
 * Columns from all of a MAC's sightings, for a query that shows one row per
 * client: online when any device sees it live, last seen when any last did.
 * Needs `WINDOW mac AS (PARTITION BY c.mac_address)` in the query.
 */
export const CLIENT_MAC_COLUMNS =
  `bool_or(COALESCE(c.active, FALSE)) OVER mac AS mac_active, MAX(c.last_seen) OVER mac AS mac_last_seen`;

/**
 * Which of a client's sightings (`c`, on device `d`) holds its address now
 * (#628): one confirmed in the last quarter of an hour, a router's own (its
 * DHCP lease or ARP) before one filled in from elsewhere, then the latest
 * confirmed. A switch row keeps an address its device never reports again, so
 * "active and seen just now" says nothing about the address.
 */
export const currentIpOrder = (c: string, d: string) =>
  `(${c}.ip_seen_at > NOW() - INTERVAL '15 minutes') DESC NULLS LAST, (${c}.ip_source IS NULL AND ${d}.device_type = 'router') DESC, ` +
  `${c}.ip_seen_at DESC NULLS LAST, ${c}.active DESC, ${c}.last_seen DESC NULLS LAST`;

/**
 * The VLAN a client's sightings in a site agree on (#729), for a sighting that
 * has none: switch chips with VLANs in their own table report VLAN 0 for every
 * host, and a bridge without VLAN filtering reports none, while the router
 * above knows. Live sightings only, or all of them once none is live. Two
 * different VLANs settle nothing.
 *
 * They agree when the lowest is the highest. COUNT(DISTINCT) says the same, but
 * sorts for every client: 1.5 seconds more with 60,000 of them.
 */
const AGREED_VLAN = `CASE WHEN bool_or(COALESCE(h.active, FALSE))
              THEN CASE WHEN MIN(h.vlan_id) FILTER (WHERE h.active) = MAX(h.vlan_id) FILTER (WHERE h.active) THEN MIN(h.vlan_id) FILTER (WHERE h.active) END
              WHEN MIN(h.vlan_id) = MAX(h.vlan_id) THEN MIN(h.vlan_id) END`;

/**
 * `client_names(mac, site_id, hostname, ip_address, ip_source, vlan_id)`: a client's name and
 * address from any of its sightings in a site, for use in a WITH clause (#514).
 * Only the DHCP server, or a device that has the client in ARP, knows them,
 * and the sighting that places a client is often an access point or a switch
 * that does neither, so the client was listed with no name or address. The
 * latest live sighting that has one wins. Kept per site, so a site's users
 * don't see a name another site's devices learned. MATERIALIZED for the same
 * reason as INFRA_PORTS_CTE.
 */
export const CLIENT_NAMES_CTE = `client_names AS MATERIALIZED (
  SELECT LOWER(h.mac_address) AS mac, COALESCE(hd.site_id, 0) AS site_id,
         (array_agg(h.hostname ORDER BY h.active DESC, h.last_seen DESC NULLS LAST)
            FILTER (WHERE COALESCE(h.hostname, '') <> ''))[1] AS hostname,
         (array_agg(h.ip_address ORDER BY ${currentIpOrder('h', 'hd')})
            FILTER (WHERE COALESCE(h.ip_address, '') <> ''))[1] AS ip_address,
         (array_agg(h.ip_source ORDER BY ${currentIpOrder('h', 'hd')})
            FILTER (WHERE COALESCE(h.ip_address, '') <> ''))[1] AS ip_source,
         ${AGREED_VLAN} AS vlan_id
    FROM clients h JOIN devices hd ON hd.id = h.device_id
   GROUP BY 1, 2
)`;

/**
 * Columns from client_names for a row aliased `alias` whose device is `dev`:
 * join with `LEFT JOIN client_names cn ON ${CLIENT_NAMES_JOIN(...)}`.
 */
export const CLIENT_NAMES_JOIN = (alias: string, dev: string) =>
  `cn.mac = LOWER(${alias}.mac_address) AND cn.site_id = COALESCE(${dev}.site_id, 0)`;
export const CLIENT_NAMES_COLUMNS = `cn.hostname AS mac_hostname, cn.ip_address AS mac_ip_address, cn.ip_source AS mac_ip_source, cn.vlan_id AS mac_vlan_id`;

/** Put the per-client values over the chosen sighting's, for the response. */
export function withMacColumns<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  if ('mac_active' in out) { out.active = out.mac_active; delete out.mac_active; }
  if ('mac_last_seen' in out) { if (out.mac_last_seen != null) out.last_seen = out.mac_last_seen; delete out.mac_last_seen; }
  // The chosen sighting's own name wins; another's fills a blank (#514). The
  // address is the client's current one, from whichever sighting confirmed it
  // (#628): the chosen sighting, a switch say, can hold one long gone.
  if ('mac_hostname' in out) { if (!out.hostname && out.mac_hostname) out.hostname = out.mac_hostname; delete out.mac_hostname; }
  if ('mac_ip_address' in out) {
    if (out.mac_ip_address) { out.ip_address = out.mac_ip_address; if ('mac_ip_source' in out) out.ip_source = out.mac_ip_source; }
    delete out.mac_ip_address;
  }
  delete out.mac_ip_source;
  // The chosen sighting's own VLAN wins; the one the others agree on fills a blank (#729).
  if ('mac_vlan_id' in out) { if (out.vlan_id == null && out.mac_vlan_id != null) out.vlan_id = out.mac_vlan_id; delete out.mac_vlan_id; }
  return out as T;
}

/**
 * Order of a device's links (`tl`, from device `d`, to device `ud`) when
 * choosing its way up: the spanning-tree root port when it has one (J7); then
 * not the link that leaves through the interface holding the device's
 * management address, when that's a port of its own (an out-of-band
 * management port; a bridge is in-band and shares the uplinks); then links on
 * a bridge port, which carry the network, before links on ports outside the
 * bridge; then links heard over LLDP; then a router before a switch before
 * anything else; then not a neighbour whose own way up is this device; then
 * the oldest.
 * On an MLAG/LACP fabric nothing is the root port, and the neighbour heard on
 * a management port used to win (#363).
 *
 * LLDP because bridges don't forward it, so an LLDP neighbour is at the other
 * end of the cable. MNDP and CDP pass through a bridge: an AP behind a switch
 * also hears the router through it, on the same port, and the router won (#365).
 *
 * The last two only break ties. The STP root bridge has no root port, and its
 * links up to the router and down to an AP tied, so it went up to the AP; two
 * switches without a root port each went up to the other (#365).
 *
 * Before all of it, a managed neighbour: one the manager doesn't manage is
 * only the way up when there's no other (UPSTREAM_CANDIDATE).
 */
function upstreamLinkOrder(d: string, tl: string, ud: string, mutual: boolean): string {
  return `(${tl}.to_device_id IS NULL) ASC,
       (${tl}.stp_role = 'root') DESC NULLS LAST,
       EXISTS (
         SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${d}.ip_addresses_jsonb) = 'array' THEN ${d}.ip_addresses_jsonb ELSE '[]'::jsonb END) a
          WHERE split_part(a->>'address', '/', 1) = ${d}.ip_address
            AND a->>'interface' = ANY(string_to_array(${tl}.from_interface, '/'))
            AND NOT EXISTS (SELECT 1 FROM bridge_vlan_entries mb WHERE mb.device_id = ${d}.id AND mb.bridge = a->>'interface')
       ) ASC,
       EXISTS (
         SELECT 1 FROM bridge_vlan_entries bp
          WHERE bp.device_id = ${tl}.from_device_id
            AND (bp.port = ANY(string_to_array(${tl}.from_interface, '/'))
                 -- a member of a bonded bridge port (#363): LLDP names sfp-sfpplus1, the bridge Po1
                 OR EXISTS (SELECT 1 FROM interfaces bi
                             WHERE bi.device_id = bp.device_id AND bi.name = bp.port AND bi.type = 'bond'
                               AND string_to_array(${tl}.from_interface, '/') && ${BOND_MEMBERS('bi')}))
       ) DESC,
       (COALESCE(${tl}.discovered_by, '') ILIKE '%lldp%') DESC,
       ${deviceTier(ud)} ASC,${mutual ? `
       ${goesUpThrough(tl, ud)} ASC,` : ''}
       ${tl}.id`;
}


/** Whether the neighbour `ud` (at the far end of `tl`) would itself go up to `tl`'s device. */
function goesUpThrough(tl: string, ud: string): string {
  return `COALESCE((
         SELECT nl.to_device_id = ${tl}.from_device_id
           FROM topology_links nl
           JOIN devices nd ON nd.id = nl.to_device_id
          WHERE nl.from_device_id = ${tl}.to_device_id
          ORDER BY ${upstreamLinkOrder(ud, 'nl', 'nd', false)}
          LIMIT 1
       ), FALSE)`;
}

/**
 * Links that can be a device's way up: to a managed device, or to one the
 * manager doesn't manage that was heard over LLDP, so is at the other end of
 * the cable. CAPs behind an unmanaged switch had no way up at all (#365).
 */
export const UPSTREAM_CANDIDATE = `(tl.to_device_id IS NOT NULL OR COALESCE(tl.discovered_by, '') ILIKE '%lldp%')`;

/**
 * The chosen link (`tl`, from `d` to `ud`) leads down, not up: the neighbour
 * goes up through this device, and is a switch or AP under a router (or an AP
 * under a switch). This device is then the top of the site and has no way up.
 * The gateway router went up into its own LAN (#365). Two of a kind are left
 * alone: there, which is on top can't be told.
 */
export const UPSTREAM_IS_TOP = `(${deviceTier('d')} < ${deviceTier('ud')} AND ${goesUpThrough('tl', 'ud')})`;

/** The ORDER BY for a device's way up. The query needs `topology_links tl`, `devices d` (from) and `devices ud` (to). */
export const UPSTREAM_LINK_ORDER = upstreamLinkOrder('d', 'tl', 'ud', true);

/**
 * A sighting whose MAC is a managed device's own (any interface or radio it
 * has) or a VRRP virtual router MAC, 00:00:5e:00:01:xx for IPv4 and
 * 00:00:5e:00:02:xx for IPv6 (RFC 5798). Neither is a client (#363).
 */
export const MANAGED_MAC = `(LOWER(c.mac_address) LIKE '00:00:5e:00:01:%' OR LOWER(c.mac_address) LIKE '00:00:5e:00:02:%'
  OR UPPER(c.mac_address) IN (SELECT UPPER(i.mac_address) FROM interfaces i WHERE i.mac_address IS NOT NULL
                               UNION SELECT UPPER(w.mac_address) FROM wireless_interfaces w WHERE w.mac_address IS NOT NULL))`;

/** Roles that make an SNMP or UniFi device network gear. "other" may be a server, a printer or a UPS: still a client. */
const GEAR_ROLES = `('gateway', 'switch', 'ap')`;

/**
 * The MACs of SNMP devices that are network gear (#729): a switch running SwOS
 * doesn't announce that it's one.
 *
 *  - The one the site's devices have at the device's own address: a neighbour
 *    heard there, or the client confirmed there last. Not a client that has
 *    since had another address for a day: a switch's row keeps the old one (#628).
 *  - The ones its ports report over SNMP.
 *  - For a switch, the ones just above its own, as many as it has ports: SwOS
 *    sends spanning tree from its ports' MACs, its own plus the port's number.
 *    Not one that has ever had an address here: that's somebody's device.
 */
const SNMP_GEAR_MACS = `
  WITH snmp_own AS (
    SELECT s.id, s.site_id, s.address FROM client_ip_sources s WHERE s.enabled AND s.role IN ${GEAR_ROLES}
    UNION SELECT s.id, s.site_id, host(gn.gateway) FROM client_ip_sources s JOIN gateway_networks gn ON gn.source_id = s.id
           WHERE s.enabled AND s.role IN ${GEAR_ROLES} AND gn.gateway IS NOT NULL
  ), snmp_macs AS (
    SELECT so.id, UPPER(st.neighbor_mac) AS mac FROM snmp_own so
      JOIN devices sd ON sd.site_id = so.site_id
      JOIN topology_links st ON st.from_device_id = sd.id AND st.to_device_id IS NULL AND st.neighbor_address = so.address
     WHERE st.neighbor_mac IS NOT NULL
    UNION SELECT latest.id, UPPER(latest.mac_address) FROM (
      SELECT DISTINCT ON (so.id, so.address) so.id, so.site_id, sc.mac_address, sc.ip_seen_at
        FROM snmp_own so
        JOIN devices sd ON sd.site_id = so.site_id
        JOIN clients sc ON sc.device_id = sd.id AND sc.ip_address = so.address AND sc.ip_seen_at IS NOT NULL
       ORDER BY so.id, so.address, sc.ip_seen_at DESC
    ) latest
     WHERE NOT EXISTS (
       SELECT 1 FROM clients oc JOIN devices od ON od.id = oc.device_id
        WHERE oc.mac_address = latest.mac_address AND od.site_id = latest.site_id AND COALESCE(oc.ip_address, '') <> ''
          AND oc.ip_seen_at > latest.ip_seen_at + INTERVAL '1 day'
          AND NOT EXISTS (SELECT 1 FROM snmp_own mine WHERE mine.id = latest.id AND mine.address = oc.ip_address))
  ), snmp_ports AS (
    SELECT s.id, s.role, gs.status->'interfaces' AS list FROM client_ip_sources s JOIN gateway_status gs ON gs.source_id = s.id
     WHERE s.enabled AND s.role IN ${GEAR_ROLES} AND jsonb_typeof(gs.status->'interfaces') = 'array'
  ), snmp_next AS (
    SELECT UPPER(regexp_replace(lpad(to_hex(
             CASE WHEN m.mac ~ '^([0-9A-F]{2}:){5}[0-9A-F]{2}$' THEN ('x' || lpad(replace(m.mac, ':', ''), 16, '0'))::bit(64)::bigint END + n
           ), 12, '0'), '(..)(?!$)', '\\1:', 'g')) AS mac
      FROM snmp_macs m JOIN snmp_ports p ON p.id = m.id AND p.role = 'switch'
     CROSS JOIN LATERAL generate_series(1, LEAST(jsonb_array_length(p.list), 64)) n
  )
  SELECT mac FROM snmp_macs
  UNION SELECT UPPER(i->>'mac') FROM snmp_ports p CROSS JOIN LATERAL jsonb_array_elements(p.list) i WHERE i->>'mac' IS NOT NULL
  UNION SELECT x.mac FROM snmp_next x WHERE x.mac IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM clients ac WHERE UPPER(ac.mac_address) = x.mac AND COALESCE(ac.ip_address, '') <> '')`;

/**
 * A sighting that's network gear MikroMan doesn't manage as a MikroTik:
 *
 *  - A switch, router or access point that announces itself over
 *    LLDP/CDP/MNDP: a neighbour whose enabled capabilities include bridge,
 *    router or wlan-ap. One that also says telephone is kept as a client, since
 *    an IP phone with a PC port reports bridge too.
 *  - An SNMP device or a UniFi console's device whose role says so (#729).
 */
export const OTHER_GEAR_MAC = `(UPPER(c.mac_address) IN (SELECT UPPER(t.neighbor_mac) FROM topology_links t
                                WHERE t.neighbor_mac IS NOT NULL
                                  AND t.neighbor_caps ~* '(^|,)\\s*(bridge|router|wlan-ap)\\s*(,|$)'
                                  AND t.neighbor_caps !~* 'telephone'
                               UNION SELECT UPPER(u.mac) FROM unifi_devices u JOIN unifi_consoles uc ON uc.id = u.console_id
                                WHERE uc.enabled AND u.mac IS NOT NULL AND u.role IN ${GEAR_ROLES})
  OR UPPER(c.mac_address) IN (${SNMP_GEAR_MACS}))`;

/** Network gear, managed or not: not a client. */
export const INFRA_MAC = `(${MANAGED_MAC} OR ${OTHER_GEAR_MAC})`;
