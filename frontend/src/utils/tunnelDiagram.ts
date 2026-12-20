/**
 * What a site-to-site tunnel's diagram shows (#660): each site with its
 * networks, internet address and tunnel address, each link between them with
 * its state, and what each site reaches through it. Built from what MikroMan
 * stored when it set the tunnel up, and the last slow poll; nothing is read
 * from the routers here.
 */
import type { IpsecTunnelView, WgTunnelView } from '../services/api';

export type LinkState = 'up' | 'down' | 'unknown';

export interface DiagramEnd {
  /** The site's name, or the router's when it has no site (or isn't in MikroMan). */
  title: string;
  router: string;
  lans: string[];
  /** Its internet address (and port); null: behind NAT, it dials out. */
  wan: string | null;
  /** Its address inside the tunnel, with the prefix. */
  tunnelIp: string | null;
  /** Why this end isn't the whole story: not managed here, removed, not set up yet. */
  note: string | null;
}

export interface DiagramLink {
  label: string;
  detail: string;
  state: LinkState;
  stateText: string;
  aWan: string | null;
  bWan: string | null;
  aIp: string | null;
  bIp: string | null;
}

export interface TunnelDiagramModel {
  kind: 'WireGuard' | 'IPsec';
  name: string;
  a: DiagramEnd;
  b: DiagramEnd;
  links: DiagramLink[];
  details: { label: string; value: string }[];
  /** One line per direction: who reaches what, and how. */
  routes: string[];
  /** Every link up: the routes are in use, not just set up. */
  up: boolean;
}

/** The two host addresses of a /30 or /31 link, with the prefix, as the backend gives them out. */
export function linkHosts(cidr: string): { a: string; b: string } | null {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(30|31)$/.exec(cidr.trim());
  if (!m) return null;
  const n = m[1].split('.').reduce((x, o) => x * 256 + Number(o), 0);
  const prefix = Number(m[2]);
  const base = n - (n % (prefix === 30 ? 4 : 2));
  const first = prefix === 30 ? base + 1 : base;
  const ip = (v: number) => [Math.floor(v / 16777216) % 256, Math.floor(v / 65536) % 256, Math.floor(v / 256) % 256, v % 256].join('.');
  return { a: `${ip(first)}/${prefix}`, b: `${ip(first + 1)}/${prefix}` };
}

const bare = (cidr: string | null) => (cidr ? cidr.split('/')[0] : null);
const list = (xs: string[]) => (xs.length ? xs.join(', ') : 'no networks');

function ago(sec: number): string {
  if (sec < 120) return `${sec} s ago`;
  if (sec < 7200) return `${Math.round(sec / 60)} min ago`;
  return `${Math.round(sec / 3600)} h ago`;
}

/** Both ends in one site: each is called by its router's name instead. */
function distinct(a: DiagramEnd, b: DiagramEnd): [DiagramEnd, DiagramEnd] {
  return a.title === b.title ? [{ ...a, title: a.router }, { ...b, title: b.router }] : [a, b];
}

function endNote(configured: boolean | undefined, deleted: boolean, external = false): string | null {
  if (external) return 'Set up by hand, not managed by MikroMan';
  if (deleted) return 'No longer in MikroMan';
  if (configured === false) return 'Removed from this router';
  if (configured === undefined) return 'Not set up yet';
  return null;
}

export function wgDiagram(t: WgTunnelView): TunnelDiagramModel {
  const hosts = linkHosts(t.config.link);
  const end = (k: 'a' | 'b'): DiagramEnd => {
    const e = t.ends.find((x) => x.end === k)!;
    const c = t.config[k];
    return {
      title: e.site || e.name, router: e.name, lans: c.subnets,
      wan: c.address ? `${c.address}:${c.port}` : null, tunnelIp: hosts ? hosts[k] : null,
      note: endNote(t.configured[k], e.deleted),
    };
  };
  const [a, b] = distinct(end('a'), end('b'));
  const live = t.ends.filter((e) => !e.deleted && t.configured[e.end]);
  const handshake = Math.min(...live.map((e) => e.last_handshake_sec ?? Infinity));
  const state: LinkState = live.some((e) => e.state === 'up') ? 'up' : live.some((e) => e.state === 'down') ? 'down' : 'unknown';
  const stateText = state === 'up' ? `Up, last handshake ${ago(handshake)}`
    : state === 'down' ? (Number.isFinite(handshake) ? `No handshake for ${ago(handshake).replace(' ago', '')}` : 'No handshake yet')
      : 'Not polled yet';
  const ports = [...new Set([t.config.a.port, t.config.b.port])].join(' and ');
  const ospf = t.config.routing === 'ospf';
  return {
    kind: 'WireGuard', name: t.name, a, b,
    links: [{
      label: 'WireGuard tunnel', detail: `Encrypted, UDP ${ports}`, state, stateText,
      aWan: a.wan, bWan: b.wan, aIp: a.tunnelIp, bIp: b.tunnelIp,
    }],
    details: [
      { label: 'VPN type', value: 'WireGuard, site to site' },
      { label: 'Interface', value: `wg-${t.name}` },
      { label: 'Tunnel network', value: t.config.link },
      { label: `${a.title} tunnel address`, value: a.tunnelIp ?? '—' },
      { label: `${b.title} tunnel address`, value: b.tunnelIp ?? '—' },
      { label: 'UDP port', value: ports },
      { label: 'Routing', value: ospf ? 'OSPF over the tunnel' : 'Static routes' },
    ],
    routes: [
      `${a.title} reaches ${list(b.lans)} ${ospf ? 'learned by OSPF' : 'by static route'} via ${bare(b.tunnelIp) ?? 'the tunnel'}`,
      `${b.title} reaches ${list(a.lans)} ${ospf ? 'learned by OSPF' : 'by static route'} via ${bare(a.tunnelIp) ?? 'the tunnel'}`,
    ],
    up: state === 'up',
  };
}

const CIPHER: Record<string, string> = { 'aes-256-gcm': 'AES-256-GCM', 'aes-128-gcm': 'AES-128-GCM', 'aes-256-cbc': 'AES-256-CBC' };

export function ipsecDiagram(t: IpsecTunnelView): TunnelDiagramModel {
  const route = t.mode === 'route';
  const several = t.config.links.length > 1;
  const end = (k: 'a' | 'b'): DiagramEnd => {
    const e = t.ends.find((x) => x.end === k)!;
    const first = t.config.links[0];
    const hosts = route && first ? linkHosts(first.tunnel) : null;
    return {
      title: e.site || e.name, router: e.name, lans: t.config[k].subnets,
      wan: first ? (k === 'a' ? first.aAddress : first.bAddress) || null : null,
      tunnelIp: hosts ? hosts[k] : null,
      note: endNote(t.configured[k], e.deleted, e.external),
    };
  };
  const [a, b] = distinct(end('a'), end('b'));
  const watched = t.ends.filter((e) => !e.external && !e.deleted);
  const links: DiagramLink[] = t.config.links.map((l, i) => {
    const seen = watched.map((e) => e.links[i]).filter((s): s is NonNullable<typeof s> => !!s);
    const up = seen.find((s) => s.status === 'up');
    const state: LinkState = up ? 'up' : seen.length ? 'down' : 'unknown';
    const hosts = route ? linkHosts(l.tunnel) : null;
    return {
      label: several ? `Link ${i + 1}${i === 0 ? ', preferred' : ''}` : 'IPsec tunnel',
      detail: `Encrypted, ${CIPHER[t.config.cipher] ?? t.config.cipher}${route && several ? `, distance ${l.distance}` : ''}`,
      state,
      stateText: up ? (up.uptime ? `Up ${up.uptime}` : 'Up') : seen.length ? seen[0].state : 'Not polled yet',
      aWan: l.aAddress || null, bWan: l.bAddress || null, aIp: hosts?.a ?? null, bIp: hosts?.b ?? null,
    };
  });
  const initiator = t.ends.find((e) => e.end === t.config.initiator);
  const how = (to: DiagramEnd) => (route ? `by route via ${bare(to.tunnelIp) ?? 'the tunnel'}` : 'by IPsec policy');
  return {
    kind: 'IPsec', name: t.name, a, b, links,
    details: [
      { label: 'VPN type', value: `IPsec, ${route ? 'route-based' : 'policy-based'}` },
      { label: 'Encryption', value: CIPHER[t.config.cipher] ?? t.config.cipher },
      { label: 'Key exchange', value: t.config.dh },
      { label: 'Starts the tunnel', value: initiator ? initiator.site || initiator.name : '—' },
      ...(route ? t.config.links.map((l, i) => ({ label: `${several ? `Link ${i + 1} ` : ''}tunnel network`, value: l.tunnel || '—' })) : []),
    ],
    routes: [
      `${a.title} reaches ${list(b.lans)} ${how(b)}`,
      `${b.title} reaches ${list(a.lans)} ${how(a)}`,
    ],
    // Any link up is enough: the others are the backups.
    up: links.some((l) => l.state === 'up'),
  };
}
