/**
 * The networks behind a remote site's router (#711), checked in the form as
 * the server checks them (backend utils/siteSubnets.ts): private IPv4
 * networks that overlap neither each other, the hub's own, the tunnel's, nor
 * another site's on the same hub, as the hub can only send an address one way.
 */
export const MAX_SITE_SUBNETS = 16;

interface Net { base: number; prefix: number }

function parse(text: string): Net | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const octets = m.slice(1, 5).map(Number);
  const prefix = Number(m[5]);
  if (octets.some((o) => o > 255) || prefix > 32) return null;
  return { base: network(octets.reduce((n, o) => n * 256 + o, 0), prefix), prefix };
}

const network = (n: number, prefix: number) => (prefix === 0 ? 0 : (n & ((0xffffffff << (32 - prefix)) >>> 0)) >>> 0);
const text = (n: Net) => `${[24, 16, 8, 0].map((s) => (n.base >>> s) & 255).join('.')}/${n.prefix}`;
const holds = (outer: Net, inner: Net) => outer.prefix <= inner.prefix && network(inner.base, outer.prefix) === outer.base;

const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map((t) => parse(t)!);

export function subnetsOverlap(a: string, b: string): boolean {
  const x = parse(a);
  const y = parse(b);
  return !!x && !!y && (holds(x, y) || holds(y, x));
}

/** A list of networks, checked one by one and against each other. */
export function parseSubnets(list: readonly string[]): { subnets: string[]; error: string | null } {
  const no = (error: string) => ({ subnets: [], error });
  if (list.length > MAX_SITE_SUBNETS) return no(`A site can have up to ${MAX_SITE_SUBNETS} subnets.`);
  const out: string[] = [];
  for (const raw of list) {
    const c = parse(raw);
    if (!c) return no(`"${raw.trim().slice(0, 50)}" isn't an IPv4 network, such as 192.168.62.0/24.`);
    const net = text(c);
    if (net !== raw.trim()) return no(`${raw.trim()} isn't a network address. Did you mean ${net}?`);
    if (Number(net.split('.')[0]) >= 224 && Number(net.split('.')[0]) < 240) return no(`${net} is multicast, which this tunnel can't carry: the hub's sites share its interface, and WireGuard sends an address to one of them only. For OSPF, set up a tunnel of its own under Network Services → Tunnels & PPP → Site-to-site WireGuard, with OSPF as its routing.`);
    if (!PRIVATE.some((p) => holds(p, c))) return no(`${net} isn't a private network. Only private networks can be behind a site.`);
    const clash = out.find((o) => subnetsOverlap(o, net));
    if (clash) return no(clash === net ? `${net} is listed twice.` : `${net} and ${clash} overlap.`);
    out.push(net);
  }
  return { subnets: out, error: null };
}

/** The field as typed: networks apart by commas, spaces or lines. */
export const parseSubnetsText = (typed: string) => parseSubnets(typed.split(/[\s,;]+/).filter(Boolean));

export interface SubnetSurroundings {
  hubName: string;
  /** The hub's own addresses with their prefix; empty when not known (the server checks again). */
  hubNetworks: readonly string[];
  /** The hub's tunnel address with its prefix; null when not chosen yet. */
  tunnel: string | null;
  /** The hub's other sites. */
  sites: readonly { name: string; subnets: readonly string[] }[];
}

/** Why the hub can't send these networks to the site; null when nothing known here stands in the way. */
export function subnetConflict(subnets: readonly string[], n: SubnetSurroundings): string | null {
  for (const s of subnets) {
    if (n.tunnel && subnetsOverlap(s, asNetwork(n.tunnel))) return `${s} overlaps the tunnel subnet ${asNetwork(n.tunnel)} that sites get their addresses from.`;
    const other = n.sites.find((o) => o.subnets.some((x) => subnetsOverlap(x, s)));
    if (other) {
      return `${s} is already behind the remote site ${other.name}. ${n.hubName} can only send an address to one site, so two sites with the same LAN `
        + "can't both be reached this way: use another hub for one, or renumber it.";
    }
    const own = n.hubNetworks.map(asNetwork).find((h) => subnetsOverlap(h, s));
    if (own) return `${s} overlaps ${own}, a network ${n.hubName} is on itself.`;
  }
  return null;
}

function asNetwork(cidr: string): string {
  const c = parse(cidr);
  return c ? text(c) : cidr;
}

/** The field's subnets, or what is wrong with them. */
export function checkSubnetsText(typed: string, around: SubnetSurroundings): { subnets: string[]; error: string | null } {
  const r = parseSubnetsText(typed);
  return r.error !== null ? r : { subnets: r.subnets, error: subnetConflict(r.subnets, around) };
}

/** The other sites on a hub that hold networks: not one that expired. */
export const otherSites = (sites: readonly { id: number; name: string; hub_device_id: number; subnets?: string[]; expired_at: string | null }[], hubId: number, except: number | null) =>
  sites.filter((s) => s.hub_device_id === hubId && s.id !== except && s.expired_at === null && s.subnets?.length)
    .map((s) => ({ name: s.name, subnets: s.subnets! }));
