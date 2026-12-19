/**
 * The script an admin pastes into a remote site router's terminal so it dials
 * the hub over WireGuard ("Connect remote site", #567).
 *
 * The site's key pair is made in the browser; its private key goes only into
 * this script, on the WireGuard interface, and is never stored or sent to the
 * hub. The script is RouterOS 7 and safe to run twice: every item is looked up
 * by a key that includes the marker comment, added only when missing, then set
 * to the values below. It only changes items carrying the marker comment; when
 * the interface name, the hub's peer or the comment is taken by something it
 * didn't make, it stops with `:error` before its first change.
 */
import { rosQuote } from './rosQuote';
import { rosDurationSeconds } from './rosDuration';
import { endpointWithPort } from './wireguardClientConf';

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
  hubPublicKey: string;
  endpoint: string;
  hubPort: number;
  hub: string;
  keepalive: string;
  ports: number[];
  comment: string;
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
  const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
  const net = (site & mask) >>> 0;
  const broadcast = (net | (~mask >>> 0)) >>> 0;
  // A /31 (RFC 3021) has two hosts and a /32 one: neither has a network or
  // broadcast address to avoid.
  const edge = (n: number) => prefix <= 30 && (n === net || n === broadcast);
  if (edge(site)) throw new Error('Tunnel address is the network or broadcast address of its subnet; pick a host address.');

  const hub = ipv4(input.hubTunnelAddress.trim());
  if (hub === null) throw new Error('Hub tunnel address must be an IPv4 address without a prefix, e.g. 10.255.0.1.');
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

  return {
    iface,
    privateKey: input.privateKey.trim(),
    siteAddress: `${ipv4Text(site)}/${prefix}`,
    network: ipv4Text(net),
    hubPublicKey: input.hubPublicKey.trim(),
    endpoint,
    hubPort,
    hub: ipv4Text(hub),
    keepalive: `${keepaliveSeconds}s`,
    ports,
    comment,
  };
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
  /** Stops the whole script, which is one block, with a quoted message. */
  const stop = (message: string, then: string) =>
    `:error ${q(`MikroTik Manager: ${message} Nothing was changed; ${then}`)}`;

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
    '  :local drops [/ip firewall filter find where chain=input and disabled=no and dynamic=no and (action=drop or action=reject)]',
    '  :if ([:len $drops] > 0) do={',
    '    :local all [/ip firewall filter find]',
    '    :if ([:find $all $rule] > [:find $all ($drops->0)]) do={ /ip firewall filter move $rule destination=($drops->0) }',
    '  }',
    '}',
    '',
    "# API, API-SSL and SSH: where a service is limited to some addresses, add the hub's.",
    '# A service open to any address stays open, and a disabled one stays off.',
    ':foreach id in=[/ip service find where (name="api" or name="api-ssl" or name="ssh")] do={',
    '  :local svc [/ip service get $id name]',
    '  :local addrs [/ip service get $id address]',
    '  :if ([:len $addrs] > 0) do={',
    '    :local found false',
    '    :local text ""',
    '    :foreach a in=$addrs do={',
    `      :if (([:tostr $a] = ${q(c.hub)}) || ([:tostr $a] = ${hubHost})) do={ :set found true }`,
    '      :set text ($text . [:tostr $a] . ",")',
    '    }',
    `    :if (!$found) do={ /ip service set $id address=($text . ${hubHost}) }`,
    '  }',
    '  :if ([/ip service get $id disabled]) do={ :put ("Warning: the " . $svc . " service is disabled. This script leaves it off; enable it if MikroTik Manager should use it.") }',
    '}',
    '',
    `:put ${q(`MikroTik Manager: done. Interface ${c.iface} dials ${shown}.`)}`,
    ':put "Once the hub shows a handshake, add this router in MikroTik Manager."',
  ];

  return [
    // Only checked addresses go into comment lines: a name or comment could end the line.
    '# MikroTik Manager: connect this router to its hub over WireGuard.',
    "# Generated by MikroTik Manager. Paste it into this router's terminal (RouterOS 7).",
    `# The router dials the hub at ${shown}, takes tunnel address ${c.siteAddress},`,
    `# and lets the hub (${c.hub}) reach API, API-SSL and SSH over the tunnel only.`,
    '# Safe to run twice: each item is looked up first and updated, never added twice.',
    '# It changes only what it made itself (marked with its comment), and stops before',
    '# changing anything when a name or comment it needs belongs to something else.',
    '{',
    ...body.map((l) => (l ? `  ${l}` : l)),
    '}',
    '',
  ].join('\n');
}

/** What the script creates on the site router, for the UI and docs. Never includes the private key. */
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
  ];
}
