// NextDNS query log entries (#710), turned into the shape adguardLog.ts
// counts. Free of sockets and the database so it can be tested on its own.
//
// NextDNS is a cloud service: it sees the public address a lookup came from
// (clientIp), shared by everyone behind the same NAT. A lookup is tied to a
// client only when the log says which one it was:
//
//   - a device running a NextDNS app or its CLI reports its local address
//     (device.localIp). That address means something at the site only, so it
//     counts only when the lookup came from one of the site's public
//     addresses: a laptop at a café has a 192.168.1.20 there too;
//   - over IPv6 there's no NAT, so an address in one of the site's own
//     networks is the client's, unless it's a router's.
//
// Anything else is kept in the site's totals, marked `unmatched`.

import net from 'net';
import { isLocalAddress } from '../netflow/attribution';
import type { QueryLogItem } from './adguardLog';

/** A GET /profiles/{profile}/logs entry, the fields used. */
export interface NextdnsEntry {
  timestamp?: string;
  domain?: string;
  status?: string;
  type?: string;
  clientIp?: string;
  device?: { id?: string; name?: string; model?: string; localIp?: string } | null;
}

/** What a site is known by on the internet. */
export interface SiteAddresses {
  /** Public addresses and networks, "a.b.c.d", "a.b.c.d/29" or an IPv6 network. */
  public: string[];
  /** The routers' own IPv6 addresses: lookups from these are forwarded for others. */
  routers6: string[];
}

function normalAddress(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const ip = v.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  return net.isIP(ip) ? ip : null;
}

const family = (ip: string) => (net.isIPv6(ip) ? 'ipv6' as const : 'ipv4' as const);

function blockList(entries: string[]): net.BlockList {
  const list = new net.BlockList();
  for (const e of entries) {
    const [addr, bits] = e.split('/');
    const ip = normalAddress(addr);
    if (!ip) continue;
    const max = net.isIPv6(ip) ? 128 : 32;
    const prefix = bits === undefined ? max : Number(bits);
    if (!Number.isInteger(prefix) || prefix < 1 || prefix > max) continue;
    list.addSubnet(ip, prefix, family(ip));
  }
  return list;
}

/** Ties an entry to a client's address, or null when it can't be. */
export function clientMatcher(site: SiteAddresses): (e: NextdnsEntry) => string | null {
  const own = blockList(site.public);
  const routers = blockList(site.routers6);
  return (e) => {
    const from = normalAddress(e.clientIp);
    if (!from || !own.check(from, family(from))) return null;
    const local = normalAddress(e.device?.localIp);
    if (local && !/^(127\.|169\.254\.|::1$|fe[89ab])/.test(local)) return local;
    return net.isIPv6(from) && !isLocalAddress(from) && !routers.check(from, 'ipv6') ? from : null;
  };
}

export function fromNextdns(entries: NextdnsEntry[], site: SiteAddresses): QueryLogItem[] {
  const match = clientMatcher(site);
  return entries.map((e) => {
    const client = match(e);
    return {
      time: e.timestamp,
      ...(client ? { client } : { unmatched: true }),
      question: { name: e.domain, type: e.type },
      // The log says which countries the answers were in, not the addresses.
      answer: null,
      // In AdGuard's terms, which summarise() reads: Filtered* is blocked.
      reason: e.status === 'blocked' ? 'FilteredBlackList' : 'NotFilteredNotFound',
    };
  });
}

/** What to tell an admin about a batch in which nothing could be tied to a client; null when something was. */
export function matchNote(entries: NextdnsEntry[], site: SiteAddresses): string | null {
  if (!entries.length) return null;
  if (!entries.some((e) => e.domain)) return 'This profile doesn’t log domain names, so there is nothing to count. Turn them on in NextDNS under Settings → Logs.';
  const match = clientMatcher(site);
  if (entries.some((e) => match(e))) return null;
  if (!entries.some((e) => normalAddress(e.clientIp))) return 'This profile doesn’t log client IPs, so lookups can’t be tied to clients. Turn them on in NextDNS under Settings → Logs.';
  if (!site.public.length) return 'MikroMan doesn’t know this site’s public address, so lookups can’t be tied to clients. Add it here.';
  const own = blockList(site.public);
  if (!entries.some((e) => { const ip = normalAddress(e.clientIp); return ip !== null && own.check(ip, family(ip)); })) {
    return 'None of the latest lookups came from this site’s public addresses, so they aren’t tied to clients. If the site’s address has changed, update it here.';
  }
  return 'The latest lookups came from the site but don’t say which device made them. A NextDNS app on the device, or the NextDNS CLI on the network, reports that.';
}
