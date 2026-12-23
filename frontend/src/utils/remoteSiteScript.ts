/**
 * The script an admin pastes into a remote site router's terminal so it dials
 * the hub over WireGuard ("Connect remote site", #567).
 *
 * The site's key pair is made in the browser; its private key goes only into
 * this script, on the WireGuard interface, and is never stored or sent to the
 * hub. The script is RouterOS 7 and safe to run twice: every item is looked up
 * by a key that includes the marker comment, added only when missing, then set
 * to the values below. It only changes items carrying the marker comment, plus
 * one thing more: where API, API-SSL or SSH is limited to some addresses, it
 * adds the hub's tunnel address to that list. When the interface name, the
 * hub's peer or the comment is taken by something it didn't make, or the
 * tunnel subnet overlaps an address the router has on another interface, it
 * stops with `:error` before its first change.
 */
import { rosQuote } from './rosQuote';
import { rosDurationSeconds } from './rosDuration';
import { endpointWithPort } from './wireguardClientConf';
import { parseSubnets, subnetsOverlap } from './remoteSiteSubnets';

export interface RemoteSiteScriptInput {
  /** The site's WireGuard interface. Default `mtm-hub`. */
  interfaceName?: string;
  /** The site's private key (base64, 44 characters). */
  privateKey: string;
  /** The site's tunnel address with its prefix, e.g. `10.255.0.5/24`. */
  tunnelAddress: string;
  hubPublicKey: string;
  /** The hub's public host name, IPv4 or IPv6 address (no port). */
  hubEndpoint: string;
  hubPort: number;
  /** The hub's IPv4 address on the tunnel, no prefix: where the manager's connections come from. */
  hubTunnelAddress: string;
  /** WireGuard persistent keepalive, a RouterOS duration. Default `25s`. */
  keepalive?: string;
  apiPorts?: { api?: number; apiSsl?: number; ssh?: number };
  /** Marker comment, also the key of the firewall rule. Default `mtm-remote-site`. */
  comment?: string;
  /** The networks behind this router the hub sends to it (#711), as `192.168.62.0/24`; none: this router only. */
  subnets?: string[];
}

export const REMOTE_SITE_DEFAULTS = {
  interfaceName: 'mtm-hub',
  keepalive: '25s',
  comment: 'mtm-remote-site',
  apiPorts: { api: 8728, apiSsl: 8729, ssh: 22 },
} as const;

export interface RemoteSiteObject {
  /** The RouterOS menu. */
  menu: string;
  /** What the script finds the item by. */
  match: string;
  description: string;
}

interface Checked {
  iface: string;
  privateKey: string;
  siteAddress: string;
  network: string;
  /** The tunnel subnet, e.g. `10.255.0.0/24`. */
  subnet: string;
  prefix: number;
  /** Entry n: the tunnel subnet widened to /n, for n from 0 to `prefix`. */
  wider: string[];
  hubPublicKey: string;
  endpoint: string;
  hubPort: number;
  hub: string;
  keepalive: string;
  ports: number[];
  comment: string;
  subnets: string[];
}

// 32 bytes of base64: 43 characters, the last carrying 4 bits, then one `=`.
/** WireGuard's persistent keepalive is a 16-bit count of seconds. */
const MAX_KEEPALIVE_SECONDS = 65535;

const WG_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const CONTROL = /[\x00-\x1f\x7f]/; // eslint-disable-line no-control-regex
/** One label of a host name: letters, digits and inner hyphens, up to 63 characters. */
const hostLabel = (l: string): boolean =>
  l.length >= 1 && l.length <= 63 && /^[A-Za-z0-9-]+$/.test(l) && !l.startsWith('-') && !l.endsWith('-');

function ipv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const octets = m.slice(1);
  if (octets.some((o) => Number(o) > 255 || (o.length > 1 && o.startsWith('0')))) return null;
  return octets.reduce((n, o) => n * 256 + Number(o), 0);
}

const ipv4Text = (n: number): string => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');

function ipv6(s: string): boolean {
  if (!/^[0-9A-Fa-f:.]+$/.test(s) || !s.includes(':')) return false;
  try {
    new URL(`http://[${s}]/`);
    return true;
  } catch {
    return false;
  }
}

function checkEndpoint(raw: string): string {
  const h = raw.trim();
  if (!h) throw new Error("Hub address: enter the hub's public host name or IP address.");
  if (/^\[.*\]:\d+$/.test(h) || /^[^:]+:\d+$/.test(h)) {
    throw new Error('Hub address: leave the port out and enter it as the hub port.');
  }
  const bare = h.replace(/^\[(.*)\]$/, '$1');
  if (bare.includes(':')) {
    if (ipv6(bare)) return bare;
  } else if (/^[\d.]+$/.test(bare)) {
    if (ipv4(bare) !== null) return bare;
  } else {
    const name = bare.replace(/\.$/, '');
    if (name.length <= 253 && name.split('.').every(hostLabel)) return bare;
  }
  throw new Error(`Hub address: "${h}" is not a host name, IPv4 or IPv6 address.`);
}

/** The netmask of a prefix length, 0 to 32, as a number. */
const maskOf = (bits: number): number => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);

const HUB_TUNNEL_ADDRESS = 'Hub tunnel address must be an IPv4 address without a prefix, e.g. 10.255.0.1.';

function checkPort(v: number, what: string): number {
  if (!Number.isInteger(v) || v < 1 || v > 65535) throw new Error(`${what} must be a whole number from 1 to 65535.`);
  return v;
}

function check(input: RemoteSiteScriptInput): Checked {
  const iface = (input.interfaceName ?? REMOTE_SITE_DEFAULTS.interfaceName).trim();
  if (!iface || CONTROL.test(iface)) throw new Error('Interface name: enter a name without line breaks or control characters.');

  if (!WG_KEY.test(input.privateKey.trim())) throw new Error('Private key must be a WireGuard key: 44 characters of base64 ending in "=".');
  if (!WG_KEY.test(input.hubPublicKey.trim())) throw new Error('Hub public key must be a WireGuard key: 44 characters of base64 ending in "=".');

  const tm = /^([^/]+)\/(\d{1,2})$/.exec(input.tunnelAddress.trim());
  const site = tm ? ipv4(tm[1]) : null;
  const prefix = tm ? Number(tm[2]) : NaN;
  if (site === null || !(prefix >= 1 && prefix <= 32)) {
    throw new Error('Tunnel address must be an IPv4 address with its prefix, e.g. 10.255.0.5/24.');
  }
  const mask = maskOf(prefix);
  const net = (site & mask) >>> 0;
  const broadcast = (net | (~mask >>> 0)) >>> 0;
  // A /31 (RFC 3021) has two hosts and a /32 one: neither has a network or
  // broadcast address to avoid.
  const edge = (n: number) => prefix <= 30 && (n === net || n === broadcast);
  if (edge(site)) throw new Error('Tunnel address is the network or broadcast address of its subnet; pick a host address.');

  const hub = ipv4(input.hubTunnelAddress.trim());
  if (hub === null) throw new Error(HUB_TUNNEL_ADDRESS);
  if (((hub & mask) >>> 0) !== net) throw new Error("Hub tunnel address must be inside the site's tunnel subnet.");
  if (hub === site) throw new Error('Hub tunnel address and the site tunnel address must differ.');
  if (edge(hub)) throw new Error('Hub tunnel address is the network or broadcast address of the subnet.');

  const endpoint = checkEndpoint(input.hubEndpoint);
  const hubPort = checkPort(input.hubPort, 'Hub port');

  const keepaliveSeconds = rosDurationSeconds(input.keepalive ?? REMOTE_SITE_DEFAULTS.keepalive);
  if (keepaliveSeconds === null || keepaliveSeconds < 1 || keepaliveSeconds > MAX_KEEPALIVE_SECONDS) {
    throw new Error('Keepalive must be a duration from 1s to 65535s, e.g. 25s.');
  }

  // Per member, so one given as undefined still gets its default.
  const given = input.apiPorts ?? {};
  const d = REMOTE_SITE_DEFAULTS.apiPorts;
  const p = { api: given.api ?? d.api, apiSsl: given.apiSsl ?? d.apiSsl, ssh: given.ssh ?? d.ssh };
  const ports = [
    checkPort(p.api, 'API port'), checkPort(p.apiSsl, 'API-SSL port'), checkPort(p.ssh, 'SSH port'),
  ].filter((v, i, all) => all.indexOf(v) === i);

  const comment = (input.comment ?? REMOTE_SITE_DEFAULTS.comment).trim();
  if (!comment) throw new Error('Comment: enter the marker comment the script finds its firewall rule by.');

  const subnets = checkSubnets(input.subnets, `${ipv4Text(net)}/${prefix}`);

  return {
    iface,
    privateKey: input.privateKey.trim(),
    siteAddress: `${ipv4Text(site)}/${prefix}`,
    network: ipv4Text(net),
    subnet: `${ipv4Text(net)}/${prefix}`,
    prefix,
    wider: Array.from({ length: prefix + 1 }, (_, n) => `${ipv4Text((net & maskOf(n)) >>> 0)}/${n}`),
    hubPublicKey: input.hubPublicKey.trim(),
    endpoint,
    hubPort,
    hub: ipv4Text(hub),
    keepalive: `${keepaliveSeconds}s`,
    ports,
    comment,
    subnets,
  };
}

/** The networks behind the router: checked, as they go into rules as they are. */
function checkSubnets(given: string[] | undefined, tunnel: string): string[] {
  const r = parseSubnets(given ?? []);
  if (r.error !== null) throw new Error(`Subnets: ${r.error}`);
  const clash = r.subnets.find((s) => subnetsOverlap(s, tunnel));
  if (clash) throw new Error(`Subnets: ${clash} overlaps the tunnel subnet ${tunnel}.`);
  return r.subnets;
}

/** MikroMan's NetFlow collector, sent through the tunnel (#711). */
export interface CollectorTarget { address: string; port: number }

type LanInput = Pick<Checked, 'iface' | 'hub' | 'ports' | 'comment' | 'subnets'> & { collector?: CollectorTarget | null };

/** Stops the whole script, which is one block, with a quoted message. */
const stopWith = (message: string, then: string) => `:error ${rosQuote(`MikroMan: ${message} Nothing was changed; ${then}`)}`;

/** Before any change: a forward or source NAT rule with the comment that isn't one this script makes. */
function lanChecks(c: LanInput): string[] {
  const marked = `comment=${rosQuote(c.comment)}`;
  const other = (path: string, chain: string, action: string, what: string) =>
    `:if ([:len [${path} find where chain=${chain} and ${marked}]] > [:len [${path} find where chain=${chain} and ${marked} and action=${action}]]) do={ ${stopWith(
      `a ${what} rule with the comment ${c.comment} is not one this script made.`, "change that rule's comment and run the script again.",
    )} }`;
  return [
    other('/ip firewall filter', 'forward', 'accept', 'forward firewall'),
    other('/ip firewall nat', 'srcnat', 'masquerade', 'source NAT'),
  ];
}

/**
 * The way through this router to the networks behind it (#711): from the
 * hub's tunnel address only, to those networks only, on the same ports as the
 * router itself. The source NAT is the way back: a device there may have
 * another gateway, or limit its services to its own network, and answers this
 * router's own address. Rules made for a network no longer listed go.
 */
function lanLines(c: LanInput): string[] {
  const q = rosQuote;
  const iface = q(c.iface);
  const comment = q(c.comment);
  // The firewall shows a /32 as the bare address.
  const nets = c.subnets.map((s) => s.replace(/\/32$/, ''));
  const listOf = (dsts: string[]) => `{${dsts.map(q).join(';')}}`;
  const stale = (path: string, where: string, dsts: string[]) => (dsts.length
    ? `:foreach i in=[${path} find where ${where}] do={ :if ([:typeof [:find ${listOf(dsts)} [:tostr [${path} get $i dst-address]]]] = "nil") do={ ${path} remove $i } }`
    : `:foreach i in=[${path} find where ${where}] do={ ${path} remove $i }`);
  const fwd = `chain=forward and comment=${comment} and action=accept`;
  const nat = `chain=srcnat and comment=${comment} and action=masquerade`;
  const out = [
    nets.length ? '# Rules this script made for a network no longer listed go' : '# Take off the rules this script made for networks behind this router',
    stale('/ip firewall filter', fwd, [...nets, ...(c.collector ? [c.collector.address] : [])]),
    stale('/ip firewall nat', nat, nets),
  ];
  const above = [
    '# Above the first enabled, static drop or reject rule on the forward chain',
    `:foreach rule in=[/ip firewall filter find where ${fwd}] do={`,
    '  :local drops [/ip firewall filter find where chain=forward and !disabled and !dynamic and (action=drop or action=reject)]',
    '  :if ([:len $drops] > 0) do={',
    '    :local all [/ip firewall filter find]',
    '    :if ([:find $all $rule] > [:find $all ($drops->0)]) do={ /ip firewall filter move $rule destination=($drops->0) }',
    '  }',
    '}',
  ];
  if (c.collector) {
    const flow = [`out-interface=${iface}`, 'protocol=udp', `dst-port=${c.collector.port}`];
    out.push('', '# Let the devices behind this router send NetFlow to MikroMan',
      ...findOrAdd('/ip firewall filter', [['chain', 'forward'], ['comment', comment], ['action', 'accept'], ['dst-address', q(c.collector.address)]], flow, [...flow, 'disabled=no']));
  }
  if (!nets.length) return c.collector ? [...out, ...above] : out;
  const match = [`in-interface=${iface}`, 'protocol=tcp', `src-address=${q(c.hub)}`, `dst-port=${q(c.ports.join(','))}`];
  out.push(
    '',
    '# Let the hub reach API, API-SSL and SSH on the devices in those networks, through this router',
    ...nets.flatMap((n) => findOrAdd('/ip firewall filter', [['chain', 'forward'], ['comment', comment], ['action', 'accept'], ['dst-address', q(n)]], match, [...match, 'disabled=no'])),
    ...above,
    '',
    "# They answer this router's own address, so it works whatever their gateway is",
    ...nets.flatMap((n) => findOrAdd('/ip firewall nat', [['chain', 'srcnat'], ['comment', comment], ['action', 'masquerade'], ['dst-address', q(n)]],
      [`src-address=${q(c.hub)}`], [`src-address=${q(c.hub)}`, 'disabled=no'])),
    '# Above the other source NAT rules: the first that matches is used',
    `:local mine [/ip firewall nat find where ${nat}]`,
    // Looked up rather than `comment!=`: an item without a comment may not match a negation.
    ':local top ""',
    ':foreach o in=[/ip firewall nat find where chain=srcnat and !dynamic] do={ :if ([:len $top] = 0 and [:typeof [:find $mine $o]] = "nil") do={ :set top $o } }',
    ':if ([:len $top] > 0) do={',
    '  :foreach rule in=$mine do={',
    '    :local all [/ip firewall nat find]',
    '    :if ([:find $all $rule] > [:find $all $top]) do={ /ip firewall nat move $rule destination=$top }',
    '  }',
    '}',
  );
  return out;
}

/** Stops before any change when the collector can't go through the tunnel: it's local here, or it is where the tunnel itself goes. */
function collectorChecks(c: LanInput & { collector: CollectorTarget }): string[] {
  const { address } = c.collector;
  const n = ipv4(address)!;
  const wider = Array.from({ length: 33 }, (_, bits) => `${ipv4Text((n & maskOf(bits)) >>> 0)}/${bits}`);
  return [
    '',
    `# Stop when ${address} is on a network of this router's own: entry n of the list is it widened to /n`,
    `:local around {${wider.join(';')}}`,
    `:foreach other in=[/ip address find where interface!=${rosQuote(c.iface)}] do={`,
    '  :local addr [:tostr [/ip address get $other address]]',
    '  :local slash [:find $addr "/"]',
    '  :local bits [:tonum [:pick $addr ($slash + 1) [:len $addr]]]',
    `  :if ([:toip [:pick $addr 0 $slash]] in ($around->$bits)) do={ ${stopWith(
      `${address}, MikroMan's NetFlow collector, is on a network this router has itself.`, 'turn off NetFlow through the tunnel for this site.')} }`,
    '}',
    `:foreach p in=[/interface wireguard peers find where interface=${rosQuote(c.iface)} and comment=${rosQuote(c.comment)}] do={`,
    `  :if ([:tostr [/interface wireguard peers get $p current-endpoint-address]] = ${rosQuote(address)}) do={ ${stopWith(
      `this router dials the hub at ${address}, so that address can't go through the tunnel too.`, 'turn off NetFlow through the tunnel for this site.')} }`,
    '}',
  ];
}

/**
 * The way from this router to MikroMan's NetFlow collector (#711): the hub's
 * peer takes that one address, and a route sends it there. Taken off again
 * only where these commands made the route: an address someone allowed by hand
 * stays.
 */
function collectorLines(c: LanInput): string[] {
  const q = rosQuote;
  const marked = `comment=${q(c.comment)}`;
  const peers = `[/interface wireguard peers find where interface=${q(c.iface)} and ${marked}]`;
  if (!c.collector) {
    return [
      '# Take off the way to the NetFlow collector, where these commands made one',
      `:if ([:len [/ip route find where ${marked}]] > 0) do={`,
      `  /ip route remove [/ip route find where ${marked}]`,
      `  /interface wireguard peers set ${peers} allowed-address=${q(`${c.hub}/32`)}`,
      '}',
    ];
  }
  const dst = `${c.collector.address}/32`;
  return [
    "# MikroMan's NetFlow collector goes through the tunnel: that address only",
    `/interface wireguard peers set ${peers} allowed-address=${q(`${c.hub}/32,${dst}`)}`,
    `:foreach i in=[/ip route find where ${marked}] do={ :if ([:tostr [/ip route get $i dst-address]] != ${q(dst)}) do={ /ip route remove $i } }`,
    `:if ([:len [/ip route find where ${marked}]] = 0) do={ /ip route add dst-address=${dst} gateway=${q(c.iface)} ${marked} }`,
    `/ip route set [/ip route find where ${marked}] gateway=${q(c.iface)} disabled=no`,
  ];
}

/** What the router needs for the networks behind it, alone: for a site whose script already ran (#711). */
export interface RemoteSiteLanInput {
  /** The hub's IPv4 address on the tunnel; a prefix, as a site lists it, is ignored. */
  hubTunnelAddress: string;
  subnets: string[];
  /** Send NetFlow for this collector through the tunnel; none: don't. */
  collector?: CollectorTarget | null;
}

/**
 * Why the collector can't be sent through a site's tunnel, as far as can be
 * told here; null when it can. The commands check the rest on the router.
 */
export function collectorProblem(t: CollectorTarget, site: { hubTunnelAddress: string; subnets: readonly string[]; hubEndpoint?: string | null }): string | null {
  const n = ipv4(t.address.trim());
  if (n === null) return 'The NetFlow collector address has to be an IPv4 address for this.';
  const at = ipv4Text(n);
  if (site.hubEndpoint?.trim() === at) return `The site reaches the hub at ${at}, so that address can't go through the tunnel too.`;
  if (subnetsOverlap(`${at}/32`, site.hubTunnelAddress)) return `${at} is in the tunnel subnet already.`;
  const inside = site.subnets.find((s) => subnetsOverlap(s, `${at}/32`));
  return inside ? `${at} is in ${inside}, which is behind this site.` : null;
}

/**
 * The commands for a site router that is already connected, after its subnets
 * changed: the forward and source NAT rules for them, and nothing for ones no
 * longer listed. No key in it, so it can be shown at any time.
 */
export function buildRemoteSiteLanScript(input: RemoteSiteLanInput): string {
  const hub = ipv4(input.hubTunnelAddress.trim().split('/')[0]);
  if (hub === null) throw new Error(HUB_TUNNEL_ADDRESS);
  const d = REMOTE_SITE_DEFAULTS;
  const r = parseSubnets(input.subnets);
  if (r.error !== null) throw new Error(`Subnets: ${r.error}`);
  const collector = input.collector ?? null;
  if (collector) {
    const problem = collectorProblem(collector, { hubTunnelAddress: input.hubTunnelAddress, subnets: r.subnets });
    if (problem) throw new Error(problem);
    checkPort(collector.port, 'NetFlow port');
  }
  const c: LanInput = {
    collector: collector && { address: ipv4Text(ipv4(collector.address.trim())!), port: collector.port },
    iface: d.interfaceName, comment: d.comment, hub: ipv4Text(hub), ports: [d.apiPorts.api, d.apiPorts.apiSsl, d.apiPorts.ssh], subnets: r.subnets,
  };
  const body = [
    `:if ([:len [/interface wireguard find where name=${rosQuote(c.iface)} and comment=${rosQuote(c.comment)}]] = 0) do={ ${stopWith(
      `this router has no interface ${c.iface} from the site script.`, "run this on the remote site's router.")} }`,
    ...lanChecks(c),
    ...(c.collector ? collectorChecks({ ...c, collector: c.collector }) : []),
    '',
    ...lanLines(c),
    '',
    ...collectorLines(c),
    '',
    `:put ${rosQuote((c.subnets.length ? `MikroMan: done. The hub can reach ${c.subnets.join(', ')} through this router.`
      : 'MikroMan: done. The hub can reach only this router.') + (c.collector ? ` NetFlow to ${c.collector.address} goes through the tunnel.` : ''))}`,
  ];
  return [
    "# MikroMan: the networks behind this remote site's router. Safe to run twice.",
    '{',
    ...body.map((l) => (l ? `  ${l}` : l)),
    '}',
    '',
  ].join('\n');
}

/**
 * Add the item found by `key` when it's missing, then set it: the line pair
 * that makes the script safe to run twice. Values come already quoted; the key
 * carries the marker comment, so the item found is always one the script made.
 */
function findOrAdd(path: string, key: [string, string][], addProps: string[], setProps: string[]): string[] {
  const where = key.map(([k, v]) => `${k}=${v}`).join(' and ');
  const add = [...key.map(([k, v]) => `${k}=${v}`), ...addProps].join(' ');
  return [
    `:if ([:len [${path} find where ${where}]] = 0) do={ ${path} add ${add} }`,
    `${path} set [find where ${where}] ${setProps.join(' ')}`,
  ];
}

export function buildRemoteSiteScript(input: RemoteSiteScriptInput): string {
  const c = check(input);
  const q = rosQuote;
  const iface = q(c.iface);
  const comment = q(c.comment);
  const hubKey = q(c.hubPublicKey);
  const hubHost = q(`${c.hub}/32`);
  const ifaceKey: [string, string][] = [['name', iface], ['comment', comment]];
  const hubPeer: [string, string][] = [['interface', iface], ['public-key', hubKey], ['comment', comment]];
  const addrKey: [string, string][] = [['interface', iface], ['comment', comment]];
  const fwKey: [string, string][] = [['chain', 'input'], ['comment', comment], ['action', 'accept'], ['in-interface', iface]];
  const fwMatch = ['protocol=tcp', `src-address=${q(c.hub)}`, `dst-port=${q(c.ports.join(','))}`];
  const fwFind = `[/ip firewall filter find where ${fwKey.map(([k, v]) => `${k}=${v}`).join(' and ')}]`;
  const marked = `comment=${comment}`;
  const shown = endpointWithPort(c.endpoint, String(c.hubPort));
  const stop = stopWith;

  // Everything runs as one block: an `:error` in the checks ends the whole
  // paste before its first change, where top-level lines would run on.
  const body = [
    '# Stop here, before any change, when a name or comment belongs to something else',
    `:if ([:len [/interface find where name=${iface}]] > 0) do={`,
    `  :if ([:len [/interface wireguard find where name=${iface}]] = 0) do={ ${stop(
      `interface ${c.iface} already exists and is not a WireGuard interface.`, 'choose another interface name.',
    )} }`,
    `  :if ([:len [/interface wireguard find where name=${iface} and ${marked}]] = 0) do={ ${stop(
      `WireGuard interface ${c.iface} was not made by this script (its comment is not ${c.comment}).`, 'choose another interface name.',
    )} }`,
    '}',
    // Counted rather than `comment!=`: an item without a comment may not match a negation.
    `:if ([:len [/interface wireguard peers find where interface=${iface} and public-key=${hubKey}]] > [:len [/interface wireguard peers find where interface=${iface} and public-key=${hubKey} and ${marked}]]) do={ ${stop(
      `interface ${c.iface} has a peer with the hub's public key that this script did not make.`, 'remove that peer and run the script again.',
    )} }`,
    `:if ([:len [/ip firewall filter find where chain=input and ${marked}]] > [:len [/ip firewall filter find where chain=input and ${marked} and action=accept]]) do={ ${stop(
      `an input firewall rule with the comment ${c.comment} is not an accept rule.`, "change that rule's comment or choose another marker comment.",
    )} }`,
    ...(c.subnets.length ? lanChecks(c) : []),
    '',
    // Two IPv4 subnets overlap when they agree on the bits of the shorter
    // prefix. Each address is a.b.c.d/n: it overlaps the tunnel subnet when
    // a.b.c.d is in the tunnel subnet widened to /min(n, prefix). Those widened
    // subnets are worked out here, so the router only needs `in`.
    '# Stop when the tunnel subnet overlaps an address this router has on another interface,',
    '# such as a LAN the hub would pull into the tunnel. Entry n of the list is the tunnel',
    `# subnet widened to /n: a.b.c.d/n overlaps it when a.b.c.d is in entry min(n, ${c.prefix}).`,
    `:local wider {${c.wider.join(';')}}`,
    `:foreach other in=[/ip address find where interface!=${iface}] do={`,
    '  :local addr [:tostr [/ip address get $other address]]',
    '  :local slash [:find $addr "/"]',
    '  :local bits [:tonum [:pick $addr ($slash + 1) [:len $addr]]]',
    `  :if ($bits > ${c.prefix}) do={ :set bits ${c.prefix} }`,
    `  :if ([:toip [:pick $addr 0 $slash]] in ($wider->$bits)) do={ :error (${q(`MikroMan: the tunnel subnet ${c.subnet} overlaps `)} . $addr . " on " . [/ip address get $other interface] . ${q(' (disabled addresses count too). Nothing was changed; choose another subnet on the hub.')}) }`,
    '}',
    '',
    "# WireGuard interface, with this router's private key",
    ...findOrAdd('/interface wireguard', ifaceKey, [], [`private-key=${q(c.privateKey)}`]),
    '',
    "# The hub as its peer; peers this script didn't add are left alone.",
    '# A hub peer it added before under another public key is removed, so one hub peer remains.',
    '# The keepalive keeps the way open through NAT.',
    `:foreach i in=[/interface wireguard peers find where interface=${iface} and ${marked}] do={ :if ([/interface wireguard peers get $i public-key] != ${hubKey}) do={ /interface wireguard peers remove $i } }`,
    ...findOrAdd('/interface wireguard peers', hubPeer, [`allowed-address=${hubHost}`], [
      `endpoint-address=${q(c.endpoint)}`, `endpoint-port=${c.hubPort}`, `allowed-address=${hubHost}`,
      `persistent-keepalive=${q(c.keepalive)}`,
    ]),
    '',
    "# Tunnel address: one, marked with the comment; addresses this script didn't add are left alone",
    ':local seen false',
    `:foreach i in=[/ip address find where interface=${iface} and ${marked}] do={`,
    '  :if ($seen) do={ /ip address remove $i }',
    '  :set seen true',
    '}',
    ...findOrAdd('/ip address', addrKey, [`address=${q(c.siteAddress)}`, `network=${q(c.network)}`], [
      `address=${q(c.siteAddress)}`, `network=${q(c.network)}`,
    ]),
    '',
    '# Let the hub reach API, API-SSL and SSH over the tunnel',
    ...findOrAdd('/ip firewall filter', fwKey, fwMatch, [...fwMatch, 'disabled=no']),
    '',
    '# Keep that rule above the first enabled, static drop or reject rule on the input chain',
    '{',
    `  :local rule (${fwFind}->0)`,
    // `!disabled`, not `disabled=no`: on RouterOS 7.25 `disabled=no` only finds
    // rules where it was set explicitly, so a default config's drop went unseen (#677).
    '  :local drops [/ip firewall filter find where chain=input and !disabled and !dynamic and (action=drop or action=reject)]',
    '  :if ([:len $drops] > 0) do={',
    '    :local all [/ip firewall filter find]',
    '    :if ([:find $all $rule] > [:find $all ($drops->0)]) do={ /ip firewall filter move $rule destination=($drops->0) }',
    '  }',
    '}',
    '',
    ...(c.subnets.length ? [...lanLines(c), ''] : []),
    "# API, API-SSL and SSH: where a service is limited to some addresses, add the hub's.",
    '# A service open to any address stays open, and a disabled one stays off.',
    // Like allowedFrom/allowedFromKey on the backend (utils/ipServices.ts), but
    // probed: get of a name this version lacks fails (on-error) or reads empty.
    // The names stay in variables, as a literal one this version lacks would
    // stop RouterOS from reading the script at all.
    '# The list is available-from on newer RouterOS 7 (7.25) and address before; the one holding',
    '# addresses is the one in use. :parse sets it by name, so either version reads this script.',
    // RouterOS 7.25 also lists live connections (an SSH session pasting this
    // script) as dynamic rows (utils/ipServices.ts): they're not services, and
    // setting one may fail. "dynamic" sits in a variable for the same reason
    // as available-from; a version without it fails the read, so the row is static.
    '# Rows newer RouterOS lists for live connections (dynamic) are skipped, and a row that',
    "# can't be set gets a warning instead of ending the script.",
    ':foreach id in=[/ip service find where (name="api" or name="api-ssl" or name="ssh")] do={',
    '  :local live false',
    '  :do { :local p "dynamic"; :set live ([:tostr [/ip service get $id $p]] = "true") } on-error={}',
    '  :if (!$live) do={',
    '    :local svc [/ip service get $id name]',
    '    :local key ""',
    '    :local addrs ""',
    // Reads that returned, empty or not: none means both names failed, which
    // says nothing about whether the service is open, so it warns.
    '    :local reads 0',
    '    :foreach k in={"available-from";"address"} do={',
    '      :if ($key = "") do={ :do { :local v [/ip service get $id $k]; :set reads ($reads + 1); :if ([:len $v] > 0) do={ :set key $k; :set addrs $v } } on-error={} }',
    '    }',
    `    :if ($reads = 0) do={ :put (${q("MikroMan: couldn't read the allowed addresses of ")} . $svc . ${q(`; if it is limited to some addresses, add ${c.hub}/32 to it by hand.`)}) }`,
    '    :if ($key != "") do={',
    '      :local found false',
    '      :local text ""',
    '      :foreach a in=$addrs do={',
    `        :if (([:tostr $a] = ${q(c.hub)}) || ([:tostr $a] = ${hubHost})) do={ :set found true }`,
    '        :set text ($text . [:tostr $a] . ",")',
    '      }',
    '      :if (!$found) do={',
    '        :do {',
    '          :local apply [:parse ("/ip service set \\$sid " . $key . "=\\$list")]',
    `          $apply sid=$id list=($text . ${hubHost})`,
    `        } on-error={ :put (${q("MikroMan: couldn't update the allowed addresses of ")} . $svc . ${q(`; add ${c.hub}/32 to it by hand.`)}) }`,
    '      }',
    '    }',
    '    :if ([/ip service get $id disabled]) do={ :put ("Warning: the " . $svc . " service is disabled. This script leaves it off; enable it if MikroMan should use it.") }',
    '  }',
    '}',
    '',
    `:put ${q(`MikroMan: done. Interface ${c.iface} dials ${shown}.`)}`,
    ':put "Once the hub shows a handshake, add this router in MikroMan."',
  ];

  return [
    // Only checked addresses go into comment lines: a name or comment could end the line.
    '# MikroMan: connect this router to its hub over WireGuard.',
    "# Generated by MikroMan. Paste it into this router's terminal (RouterOS 7).",
    `# The router dials the hub at ${shown}, takes tunnel address ${c.siteAddress},`,
    `# and lets the hub (${c.hub}) reach API, API-SSL and SSH over the tunnel only.`,
    ...(c.subnets.length ? [`# It also lets the hub reach those services on the devices in ${c.subnets.join(', ')}.`] : []),
    '# Safe to run twice: each item is looked up first and updated, never added twice.',
    '# It changes only what it made itself (marked with its comment), and one thing more:',
    `# where API, API-SSL or SSH is limited to some addresses, it adds the hub (${c.hub}/32).`,
    '# It stops before changing anything when a name or comment it needs belongs to something',
    `# else, or when the tunnel subnet ${c.subnet} overlaps an address this router has.`,
    '{',
    ...body.map((l) => (l ? `  ${l}` : l)),
    '}',
    '',
  ].join('\n');
}

/**
 * What the script sets up on the site router, for the UI and docs: what it
 * creates, then the service allowance it adds. Never includes the private key.
 */
export function remoteSiteScriptObjects(input: RemoteSiteScriptInput): RemoteSiteObject[] {
  const c = check(input);
  return [
    { menu: '/interface wireguard', match: `name=${c.iface}, comment=${c.comment}`, description: `WireGuard interface ${c.iface}` },
    {
      menu: '/interface wireguard peers',
      match: `interface=${c.iface}, public-key=${c.hubPublicKey}, comment=${c.comment}`,
      description: `The hub as its peer: ${endpointWithPort(c.endpoint, String(c.hubPort))}, allowed address ${c.hub}/32, keepalive ${c.keepalive}; a hub peer it added before under another public key is removed, and peers this script didn't add are left alone`,
    },
    {
      menu: '/ip address',
      match: `interface=${c.iface}, comment=${c.comment}`,
      description: `Tunnel address ${c.siteAddress}; addresses this script didn't add are left alone`,
    },
    {
      menu: '/ip firewall filter',
      match: `chain=input, comment=${c.comment}, action=accept, in-interface=${c.iface}`,
      description: `Input rule accepting TCP ${c.ports.join(',')} from ${c.hub} on ${c.iface}, above the first enabled, static drop or reject rule on the input chain`,
    },
    ...lanObjects(c),
    serviceObject(c.hub),
  ];
}

function lanObjects(c: LanInput): RemoteSiteObject[] {
  if (!c.subnets.length) return [];
  const nets = c.subnets.join(', ');
  return [
    {
      menu: '/ip firewall filter',
      match: `chain=forward, comment=${c.comment}, action=accept`,
      description: `Forward rule${c.subnets.length > 1 ? 's' : ''} accepting TCP ${c.ports.join(',')} from ${c.hub} to ${nets}, above the first enabled, static drop or reject rule on the forward chain`,
    },
    {
      menu: '/ip firewall nat',
      match: `chain=srcnat, comment=${c.comment}, action=masquerade`,
      description: `Source NAT for ${c.hub} to ${nets}, so devices there answer this router whatever their gateway is`,
    },
  ];
}

function serviceObject(hub: string): RemoteSiteObject {
  return {
    menu: '/ip service',
    match: 'name=api, api-ssl, ssh',
    description: `Adds ${hub}/32 to the allowed addresses of API, API-SSL and SSH where they are limited to some addresses (left as is where open to any address); no service is enabled or disabled`,
  };
}

/**
 * The one change the script makes to something it didn't create: the hub's
 * address on the allowed addresses of API, API-SSL and SSH. The last entry of
 * `remoteSiteScriptObjects`, from the hub's tunnel address alone (a prefix,
 * as a site lists it, is ignored), so the remove dialog can name it without
 * the site's key.
 */
export function remoteSiteServiceObject(hubTunnelAddress: string): RemoteSiteObject {
  const [address, bits, extra] = hubTunnelAddress.trim().split('/');
  const prefixOk = bits === undefined || (/^\d{1,2}$/.test(bits) && Number(bits) <= 32);
  const hub = extra === undefined && prefixOk ? ipv4(address) : null;
  if (hub === null) throw new Error(HUB_TUNNEL_ADDRESS);
  return serviceObject(ipv4Text(hub));
}
