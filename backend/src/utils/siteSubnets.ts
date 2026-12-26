/**
 * The subnets behind a remote site's router (#711): what may be routed to a
 * site through its hub. Private IPv4 networks, none of them overlapping
 * another, the hub's own networks, or another site's on the same hub: the hub
 * can only send an address one way. The browser checks the same
 * (frontend utils/remoteSiteSubnets.ts); this is what counts.
 */
import { cidrText, parseCidr, type Cidr } from './ipv4Renumber';

export const MAX_SITE_SUBNETS = 16;

const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map((t) => parseCidr(t)!);

const holds = (outer: Cidr, inner: Cidr) => outer.prefix <= inner.prefix && parseCidr(`${cidrText(inner).split('/')[0]}/${outer.prefix}`)!.base === outer.base;

/** Whether two IPv4 networks share any address. False when either isn't one (IPv6, say). */
export function subnetsOverlap(a: string, b: string): boolean {
  const x = parseCidr(a);
  const y = parseCidr(b);
  return !!x && !!y && (holds(x, y) || holds(y, x));
}

/** An IPv4 network in its usual form ("192.168.62.1/24" → "192.168.62.0/24"); anything else as it is. */
export function canonicalSubnet(text: string): string {
  const c = parseCidr(text);
  return c ? cidrText(c) : text.trim();
}

/** Whether an address ("192.168.62.5") is in one of the subnets. */
export const inSubnets = (address: string, subnets: readonly string[]): boolean => {
  const a = parseCidr(address);
  return !!a && a.prefix === 32 && subnets.some((s) => { const c = parseCidr(s); return !!c && holds(c, a); });
};

/** A site's subnets as sent, checked one by one and against each other; nothing given means none. */
export function parseSiteSubnets(v: unknown): { ok: true; subnets: string[] } | { ok: false; error: string } {
  if (v === undefined || v === null) return { ok: true, subnets: [] };
  if (!Array.isArray(v) || v.some((s) => typeof s !== 'string')) return { ok: false, error: 'subnets must be a list of networks, such as ["192.168.62.0/24"].' };
  if (v.length > MAX_SITE_SUBNETS) return { ok: false, error: `A site can have up to ${MAX_SITE_SUBNETS} subnets.` };
  const out: string[] = [];
  for (const raw of v as string[]) {
    const text = raw.trim();
    const c = /^[\d.]+\/\d{1,2}$/.test(text) ? parseCidr(text) : null;
    if (!c) return { ok: false, error: `"${text.slice(0, 50)}" isn't an IPv4 network, such as 192.168.62.0/24.` };
    const net = cidrText(c);
    if (net !== text) return { ok: false, error: `${text} isn't a network address. Did you mean ${net}?` };
    if (Number(net.split('.')[0]) >= 224 && Number(net.split('.')[0]) < 240) return { ok: false, error: `${net} is multicast, which this tunnel can't carry: the hub's sites share its interface, and WireGuard sends an address to one of them only. For OSPF, set up a tunnel of its own under Network Services → Tunnels & PPP → Site-to-site WireGuard, with OSPF as its routing.` };
    if (!PRIVATE.some((p) => holds(p, c))) return { ok: false, error: `${net} isn't a private network. Only private networks can be behind a site.` };
    const clash = out.find((o) => subnetsOverlap(o, net));
    if (clash) return { ok: false, error: clash === net ? `${net} is listed twice.` : `${net} and ${clash} overlap.` };
    out.push(net);
  }
  return { ok: true, subnets: out };
}

export interface SubnetNeighbours {
  hubName: string;
  /** The hub's own addresses, with their prefix. */
  hubNetworks: readonly string[];
  /** Every other peer's allowed addresses on the site's WireGuard interface, and whose they are. */
  peers: readonly { allowed: string; name: string }[];
  /** The hub's other sites and their subnets. */
  sites: readonly { name: string; subnets: readonly string[] }[];
  /** The site's tunnel subnet. */
  tunnel: string;
}

/** Why the hub can't send these subnets to the site; null when it can. */
export function subnetConflict(subnets: readonly string[], n: SubnetNeighbours): string | null {
  for (const s of subnets) {
    if (subnetsOverlap(s, n.tunnel)) return `${s} overlaps the tunnel subnet ${canonicalSubnet(n.tunnel)} that sites get their addresses from.`;
    for (const other of n.sites) {
      const hit = other.subnets.find((o) => subnetsOverlap(o, s));
      if (hit) {
        return `${s} is already behind the remote site ${other.name}${hit === s ? '' : ` (${hit})`}. ${n.hubName} can only send an address to one site, `
          + 'so two sites with the same LAN can\'t both be reached this way: use another hub for one, or renumber it.';
      }
    }
    const own = n.hubNetworks.find((h) => subnetsOverlap(h, s));
    if (own) return `${s} overlaps ${canonicalSubnet(own)}, a network ${n.hubName} is on itself.`;
    const peer = n.peers.find((p) => subnetsOverlap(p.allowed, s));
    if (peer) return `${s} overlaps ${peer.allowed}, which ${n.hubName}'s WireGuard peer ${peer.name} already has.`;
  }
  return null;
}
