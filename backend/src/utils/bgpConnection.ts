/**
 * A BGP connection to add, checked (the route used to pass the request body
 * to RouterOS as it came). RouterOS 7.20+ needs an instance, which carries the
 * local AS; 7.0–7.19 takes the local AS on the connection; 6 adds a peer.
 */
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9A-Fa-f:]{2,39}$/;
export const BGP_ROLES = ['ebgp', 'ibgp', 'ebgp-customer', 'ebgp-provider', 'ebgp-peer', 'ebgp-rs', 'ebgp-rs-client', 'ibgp-rr', 'ibgp-rr-client'] as const;

/** RouterOS 7's multi-core choices for a connection's input and output (#629). */
export const BGP_AFFINITIES = ['afi', 'alone', 'instance', 'main', 'remote-as', 'vrf'] as const;

/** How the next hop of routes sent to the peer is chosen (#629). */
export const BGP_NEXTHOP_CHOICES = ['default', 'force-self', 'propagate'] as const;

/** When a default route is sent to the peer (#629). */
export const BGP_DEFAULT_ORIGINATE = ['always', 'if-installed', 'never'] as const;

/** What RouterOS 7.25 takes for output.redistribute (#629). */
export const BGP_REDISTRIBUTE = ['connected', 'static', 'ospf', 'isis', 'rip', 'bgp', 'bgp-mpls-vpn', 'dhcp', 'fantasy', 'modem', 'vpn'] as const;

/**
 * The connection's other settings (#629). A field left out stays as it is on
 * the device; an empty filter, affinity or password is cleared.
 */
export interface BgpOptions {
  multihop?: boolean;
  useBfd?: boolean;
  tcpMd5Key?: string;
  inputFilter?: string;
  outputFilter?: string;
  inputAffinity?: string;
  outputAffinity?: string;
  /** The address list whose networks are advertised to the peer (RouterOS 7). */
  outputNetwork?: string;
  /** The address the connection is made from (RouterOS 7). */
  localAddress?: string;
  nexthopChoice?: string;
  /** Send a default route: always, if-installed or never. */
  defaultOriginate?: string;
  /** The kinds of routes sent besides BGP's own (RouterOS 7); empty for none. */
  redistribute?: string[];
  keepSentAttributes?: boolean;
  removePrivateAs?: boolean;
  /** The address list of prefixes accepted from the peer (RouterOS 7). */
  acceptNlri?: string;
}

export interface BgpConnectionInput {
  name: string;
  remoteAddress: string;
  /** Null: left out, so RouterOS 7 takes the AS the peer gives (#629). RouterOS 6 needs one. */
  remoteAs: string | null;
  role: string;
  /** Used where the device has no instance yet (7.20+) or wants it on the connection (7.0–7.19). */
  localAs: string | null;
  instance: string | null;
  options: BgpOptions;
}

const CHAIN = /^[A-Za-z0-9._-]{1,64}$/;
/** An address list name, as RouterOS allows them in practice (no spaces or quotes). */
const LIST = /^[A-Za-z0-9._:-]{1,64}$/;
const flag = (v: unknown): boolean | null => (v === true || v === 'yes' || v === 'true' ? true : v === false || v === 'no' || v === 'false' ? false : null);

/** The optional settings in a request body, checked. */
export function parseBgpOptions(body: Record<string, unknown>): BgpOptions | { error: string } {
  const o: BgpOptions = {};
  for (const [key, field, label] of [['multihop', 'multihop', 'Multihop'], ['use_bfd', 'useBfd', 'BFD'],
    ['keep_sent_attributes', 'keepSentAttributes', 'Keep sent attributes'], ['remove_private_as', 'removePrivateAs', 'Remove private AS']] as const) {
    if (body[key] === undefined) continue;
    const f = flag(body[key]);
    if (f === null) return { error: `${label} must be on or off` };
    o[field] = f;
  }
  if (body.tcp_md5_key !== undefined) {
    const k = String(body.tcp_md5_key ?? '');
    if (k.length > 80 || [...k].some((ch) => ch.charCodeAt(0) < 32)) return { error: 'The TCP MD5 password can be up to 80 characters, with no control characters' };
    o.tcpMd5Key = k;
  }
  for (const [key, field, label] of [['input_filter', 'inputFilter', 'Input filter'], ['output_filter', 'outputFilter', 'Output filter']] as const) {
    if (body[key] === undefined) continue;
    const v = String(body[key] ?? '').trim();
    if (v && !CHAIN.test(v)) return { error: `${label} must be a route filter chain name: letters, digits, dot, dash or underscore` };
    o[field] = v;
  }
  for (const [key, field, label] of [['input_affinity', 'inputAffinity', 'Input affinity'], ['output_affinity', 'outputAffinity', 'Output affinity']] as const) {
    if (body[key] === undefined) continue;
    const v = String(body[key] ?? '').trim();
    if (v && !(BGP_AFFINITIES as readonly string[]).includes(v)) return { error: `${label} must be one of ${BGP_AFFINITIES.join(', ')}` };
    o[field] = v;
  }
  if (body.output_network !== undefined) {
    const v = String(body.output_network ?? '').trim();
    if (v && !LIST.test(v)) return { error: 'Advertised networks must be an address list name' };
    o.outputNetwork = v;
  }
  if (body.local_address !== undefined) {
    const v = String(body.local_address ?? '').trim();
    if (v && !IPV4.test(v) && !(v.includes(':') && IPV6.test(v))) return { error: 'Local address must be an IP address' };
    o.localAddress = v;
  }
  if (body.default_originate !== undefined) {
    const v = String(body.default_originate ?? '').trim() || 'never';
    if (!(BGP_DEFAULT_ORIGINATE as readonly string[]).includes(v)) return { error: `Default originate must be one of ${BGP_DEFAULT_ORIGINATE.join(', ')}` };
    o.defaultOriginate = v;
  }
  if (body.redistribute !== undefined) {
    const raw = Array.isArray(body.redistribute) ? body.redistribute : String(body.redistribute ?? '').split(',');
    const v = [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
    const bad = v.find((x) => !(BGP_REDISTRIBUTE as readonly string[]).includes(x));
    if (bad) return { error: `Redistribute takes ${BGP_REDISTRIBUTE.join(', ')}; not ${bad}` };
    o.redistribute = v;
  }
  if (body.accept_nlri !== undefined) {
    const v = String(body.accept_nlri ?? '').trim();
    if (v && !LIST.test(v)) return { error: 'Accepted prefixes must be an address list name' };
    o.acceptNlri = v;
  }
  if (body.nexthop_choice !== undefined) {
    const v = String(body.nexthop_choice ?? '').trim() || 'default';
    if (!(BGP_NEXTHOP_CHOICES as readonly string[]).includes(v)) return { error: `Nexthop choice must be one of ${BGP_NEXTHOP_CHOICES.join(', ')}` };
    o.nexthopChoice = v;
  }
  return o;
}

/**
 * The options as RouterOS parameters: what to set, and what to unset (a
 * filter or affinity cleared). RouterOS 6 peers have no affinity and call the
 * filters in-filter and out-filter.
 */
export function bgpOptionParams(o: BgpOptions, ros6 = false): { set: Record<string, string>; unset: string[] } {
  const set: Record<string, string> = {};
  const unset: string[] = [];
  if (o.multihop !== undefined) set.multihop = o.multihop ? 'yes' : 'no';
  if (o.useBfd !== undefined) set['use-bfd'] = o.useBfd ? 'yes' : 'no';
  if (o.tcpMd5Key !== undefined) set['tcp-md5-key'] = o.tcpMd5Key;
  if (o.nexthopChoice !== undefined) set['nexthop-choice'] = o.nexthopChoice;
  if (o.defaultOriginate !== undefined) set[ros6 ? 'default-originate' : 'output.default-originate'] = o.defaultOriginate;
  if (o.removePrivateAs !== undefined) set[ros6 ? 'remove-private-as' : 'output.remove-private-as'] = o.removePrivateAs ? 'yes' : 'no';
  if (!ros6 && o.keepSentAttributes !== undefined) set['output.keep-sent-attributes'] = o.keepSentAttributes ? 'yes' : 'no';
  if (!ros6 && o.redistribute !== undefined) {
    if (o.redistribute.length) set['output.redistribute'] = o.redistribute.join(','); else unset.push('output.redistribute');
  }
  // RouterOS 6 peers have no affinity, advertise networks from /routing/bgp/network
  // rather than a list, and take their source as update-source: left as they are.
  const names: [keyof BgpOptions, string | null][] = ros6
    ? [['inputFilter', 'in-filter'], ['outputFilter', 'out-filter'], ['inputAffinity', null], ['outputAffinity', null],
      ['outputNetwork', null], ['localAddress', null], ['acceptNlri', null]]
    : [['inputFilter', 'input.filter'], ['outputFilter', 'output.filter-chain'], ['inputAffinity', 'input.affinity'], ['outputAffinity', 'output.affinity'],
      ['outputNetwork', 'output.network'], ['localAddress', 'local.address'], ['acceptNlri', 'input.accept-nlri']];
  for (const [field, param] of names) {
    const v = o[field] as string | undefined;
    if (v === undefined || !param) continue;
    if (v) set[param] = v; else unset.push(param);
  }
  return { set, unset };
}

const asn = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  if (!/^\d{1,10}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 4294967295 ? String(n) : null;
};

export function parseBgpConnection(body: Record<string, unknown>): BgpConnectionInput | { error: string } {
  const name = String(body.name ?? '').trim();
  if (!NAME.test(name)) return { error: 'Name is required: letters, digits, dot, dash or underscore' };
  const remoteAddress = String(body.remote_address ?? body['remote.address'] ?? '').trim();
  if (!IPV4.test(remoteAddress) && !(remoteAddress.includes(':') && IPV6.test(remoteAddress))) {
    return { error: 'Remote address must be an IP address' };
  }
  // Optional (#629): RouterOS 7 then takes the AS the peer gives.
  const rawRemote = body.remote_as ?? body['remote.as'];
  const remoteAs = rawRemote === undefined || rawRemote === null || String(rawRemote).trim() === '' ? null : asn(rawRemote);
  if (remoteAs === null && rawRemote !== undefined && rawRemote !== null && String(rawRemote).trim() !== '') {
    return { error: 'Remote AS must be a number from 1 to 4294967295' };
  }
  const role = String(body.local_role ?? body['local.role'] ?? 'ebgp').trim();
  if (!(BGP_ROLES as readonly string[]).includes(role)) return { error: `Role must be one of ${BGP_ROLES.join(', ')}` };
  const rawLocal = body.local_as ?? body.as;
  const localAs = rawLocal === undefined || rawLocal === null || String(rawLocal).trim() === '' ? null : asn(rawLocal);
  if (rawLocal !== undefined && rawLocal !== null && String(rawLocal).trim() !== '' && !localAs) {
    return { error: 'Local AS must be a number from 1 to 4294967295' };
  }
  const rawInstance = String(body.instance ?? '').trim();
  if (rawInstance && !NAME.test(rawInstance)) return { error: 'Instance is not a valid name' };
  const options = parseBgpOptions(body);
  if ('error' in options) return options;
  return { name, remoteAddress, remoteAs, role, localAs, instance: rawInstance || null, options };
}

/** A BGP instance to add or change (#629): its name, local AS and router ID (RouterOS 7.20 and later). */
export interface BgpInstanceInput { name: string; as: string; routerId: string | null; comment: string | null }

export function parseBgpInstance(body: Record<string, unknown>): BgpInstanceInput | { error: string } {
  const name = String(body.name ?? '').trim();
  if (!NAME.test(name)) return { error: 'Name is required: letters, digits, dot, dash or underscore' };
  const as = asn(body.as);
  if (!as) return { error: 'AS must be a number from 1 to 4294967295' };
  const rid = String(body.router_id ?? body['router-id'] ?? '').trim();
  if (rid && !IPV4.test(rid)) return { error: 'Router ID must be an IPv4 address, such as the loopback\'s' };
  const comment = String(body.comment ?? '').trim().slice(0, 200);
  if ([...comment].some((ch) => ch.charCodeAt(0) < 32)) return { error: 'The comment can have no control characters' };
  return { name, as, routerId: rid || null, comment: comment || null };
}

/** When an OSPF instance sends a default route into the area (#659). */
export const OSPF_ORIGINATE_DEFAULT = ['never', 'always', 'if-installed'] as const;

/** An OSPF instance's settings beyond its name and version (#659); a field left out stays as it is. */
interface OspfInstanceOptions {
  routerId?: string;
  originateDefault?: string;
  inFilterChain?: string;
  outFilterChain?: string;
  redistribute?: string[];
}

function ospfInstanceOptions(body: Record<string, unknown>): OspfInstanceOptions | { error: string } {
  const o: OspfInstanceOptions = {};
  const str = (v: unknown) => String(v ?? '').trim();
  const rid = body['router-id'] ?? body.router_id;
  if (rid !== undefined) {
    const r = str(rid);
    if (r && !IPV4.test(r)) return { error: 'Router ID must be an IPv4 address, such as the loopback\'s' };
    o.routerId = r;
  }
  const od = body['originate-default'] ?? body.originate_default;
  if (od !== undefined) {
    const v = str(od) || 'never';
    if (!(OSPF_ORIGINATE_DEFAULT as readonly string[]).includes(v)) return { error: `Originate default is one of ${OSPF_ORIGINATE_DEFAULT.join(', ')}` };
    o.originateDefault = v;
  }
  for (const [key, label, field] of [['in_filter_chain', 'In filter', 'inFilterChain'], ['out_filter_chain', 'Out filter', 'outFilterChain']] as const) {
    const raw = body[key] ?? body[key.replace(/_/g, '-')];
    if (raw === undefined) continue;
    const v = str(raw);
    if (v && !NAME.test(v)) return { error: `${label} must be a routing filter chain name: letters, digits, dot, dash or underscore` };
    o[field] = v;
  }
  if (body.redistribute !== undefined) {
    const raw = Array.isArray(body.redistribute) ? body.redistribute : str(body.redistribute).split(',');
    const v = [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
    const bad = v.find((x) => !(BGP_REDISTRIBUTE as readonly string[]).includes(x));
    if (bad) return { error: `Redistribute takes ${BGP_REDISTRIBUTE.join(', ')}; not ${bad}` };
    o.redistribute = v;
  }
  return o;
}

/**
 * An OSPF instance to add (#629): name, version and router ID, and its
 * filters, default route and redistribution (#659).
 */
export function parseOspfInstance(body: Record<string, unknown>): Record<string, string> | { error: string } {
  const name = String(body.name ?? '').trim();
  if (!NAME.test(name)) return { error: 'Name is required: letters, digits, dot, dash or underscore' };
  const out: Record<string, string> = { name };
  if (body.version !== undefined && String(body.version).trim() !== '') {
    const v = String(body.version).trim();
    if (v !== '2' && v !== '3') return { error: 'Version is 2 (IPv4) or 3 (IPv6)' };
    out.version = v;
  }
  const o = ospfInstanceOptions(body);
  if ('error' in o) return o;
  if (o.routerId) out['router-id'] = o.routerId;
  if (o.originateDefault && o.originateDefault !== 'never') out['originate-default'] = o.originateDefault;
  if (o.inFilterChain) out['in-filter-chain'] = o.inFilterChain;
  if (o.outFilterChain) out['out-filter-chain'] = o.outFilterChain;
  if (o.redistribute?.length) out.redistribute = o.redistribute.join(',');
  return out;
}

/**
 * A change to an OSPF instance (#659): what to set and what to unset. Its
 * name stays (areas name it) and so does its version. An empty router ID goes
 * back to RouterOS's own ("main"), as it can't be unset; an empty filter is
 * unset. Checked against RouterOS 7.25.
 */
export function ospfInstanceChange(body: Record<string, unknown>): { set: Record<string, string>; unset: string[] } | { error: string } {
  const o = ospfInstanceOptions(body);
  if ('error' in o) return o;
  const set: Record<string, string> = {};
  const unset: string[] = [];
  if (o.routerId !== undefined) set['router-id'] = o.routerId || 'main';
  if (o.originateDefault !== undefined) set['originate-default'] = o.originateDefault;
  if (o.inFilterChain !== undefined) { if (o.inFilterChain) set['in-filter-chain'] = o.inFilterChain; else unset.push('in-filter-chain'); }
  if (o.outFilterChain !== undefined) { if (o.outFilterChain) set['out-filter-chain'] = o.outFilterChain; else unset.push('out-filter-chain'); }
  if (o.redistribute !== undefined) set.redistribute = o.redistribute.join(',');
  if (!Object.keys(set).length && !unset.length) return { error: 'Nothing to change' };
  return { set, unset };
}
