/**
 * What a topology viewer (D85) gets: the map's shape, names and status, and
 * nothing that would tell them more about a device: no addresses, MACs,
 * models, versions, notes or clients. The interface shows only names and
 * status too, but the server is where it's enforced.
 */

/** Device fields the map draws with. */
const DEVICE_FIELDS = ['id', 'name', 'status', 'device_type', 'wifi_role', 'site_id'] as const;

type Row = Record<string, unknown>;

const pick = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k]]));

/** Link fields that name a neighbour's address or hardware. */
const LINK_DETAIL = ['neighbor_address', 'neighbor_mac', 'neighbor_platform', 'neighbor_caps', 'neighbor_description', 'host'];

export function topologyForViewer<T extends Row>(body: T): T {
  const out: Row = { ...body };
  if (Array.isArray(body.devices)) out.devices = (body.devices as Row[]).map((d) => pick(d, DEVICE_FIELDS));
  if (Array.isArray(body.links)) {
    out.links = (body.links as Row[]).map((l) => {
      const copy = { ...l };
      for (const k of LINK_DETAIL) if (k in copy) copy[k] = null;
      return copy;
    });
  }
  if (Array.isArray(body.externalNodes)) {
    out.externalNodes = (body.externalNodes as Row[]).map((n) => ({
      ...pick(n, ['id', 'name', 'caps', 'host']), address: '', platform: '', mac: '',
    }));
  }
  // The internet above a gateway: whether its WAN is up and the ISP's name, not the address.
  if (Array.isArray(body.internet)) {
    out.internet = (body.internet as Row[]).map((i) => ({
      extId: i.extId, gateway: i.gateway, ok: i.ok,
      wan: Array.isArray(i.wan) ? (i.wan as Row[]).map((w) => ({
        iface: null, address: '', up: w.up ?? null, speedMbps: null,
        isp: w.isp && typeof w.isp === 'object' ? { asn: null, org: (w.isp as Row).org ?? null, country: null } : null,
      })) : [],
    }));
  }
  if (Array.isArray(body.nodes)) {
    out.nodes = (body.nodes as Row[]).map((n) => ({
      ...n, address: null, notes: null,
      // Whether it answers ping (#708), not since when or how fast.
      monitor: n.monitor ? { state: (n.monitor as Row).state } : null,
    }));
  }
  if (Array.isArray(body.handLinks)) out.handLinks = body.handLinks;
  // Who hid which link, and the clients on the map, aren't for them.
  out.hiddenLinks = [];
  delete out.clients;
  return out as T;
}

/** Sites and site groups: names for choosing a map, nothing else. */
export function sitesForViewer(rows: Row[]): Row[] {
  return rows.map((s) => pick(s, ['id', 'name', 'group_id', 'group_name', 'is_default']));
}

export function siteGroupsForViewer(rows: Row[]): Row[] {
  return rows.map((g) => pick(g, ['id', 'name', 'site_ids']));
}
