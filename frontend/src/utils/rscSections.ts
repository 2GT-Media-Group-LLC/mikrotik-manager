/**
 * Split a RouterOS `/export` into sections a migration can take one at a time
 * (#550): the firewall, the DHCP server, the routes and so on.
 *
 * An export is a run of blocks. Each starts with a menu path at the start of a
 * line (`/ip firewall filter`), followed by its `add`/`set` lines; a long line
 * carries on, indented, after a trailing backslash, so only an unindented `/`
 * starts a block. A menu can appear more than once. Every block is filed under
 * the section of the longest prefix below that matches its path, and blocks
 * keep the export's order, which RouterOS chose so that what a line refers to
 * (a bridge, an interface list) is defined before it.
 */

export type RscSectionKey =
  | 'interfaces' | 'hardware' | 'wireless' | 'addresses' | 'dhcp-server' | 'dhcp-leases' | 'routing'
  | 'address-lists' | 'firewall' | 'users' | 'scripts' | 'other';

export interface RscSectionInfo {
  key: RscSectionKey;
  label: string;
  /** The file name, after the device's name. */
  file: string;
  description: string;
}

/** In the order a migration would import them. */
export const RSC_SECTIONS: RscSectionInfo[] = [
  { key: 'interfaces', label: 'Interfaces, bridges and VLANs', file: 'interfaces', description: 'Bridges, ports, VLANs, bonds, interface lists, tunnels' },
  { key: 'hardware', label: 'Disks and board settings', file: 'hardware', description: 'Disks, partitions and RouterBOOT settings, tied to the hardware they came from' },
  { key: 'wireless', label: 'Wireless', file: 'wireless', description: 'Wi-Fi, legacy wireless and CAPsMAN' },
  { key: 'addresses', label: 'IP addresses', file: 'addresses', description: 'IPv4 and IPv6 addresses' },
  { key: 'dhcp-server', label: 'DHCP server', file: 'dhcp-server', description: 'Servers, networks, options and pools' },
  { key: 'dhcp-leases', label: 'DHCP leases', file: 'leases', description: 'Leases and IPv6 bindings' },
  { key: 'routing', label: 'Routing', file: 'routing', description: 'Routes, routing tables, rules, OSPF, BGP and VRFs' },
  { key: 'address-lists', label: 'Firewall address lists', file: 'address-lists', description: 'IPv4 and IPv6 address lists' },
  { key: 'firewall', label: 'Firewall', file: 'firewall', description: 'Filter, NAT, mangle and raw rules, IPv4 and IPv6' },
  { key: 'users', label: 'Users and RADIUS', file: 'users-aaa', description: 'Users, groups, SSH keys and RADIUS' },
  { key: 'scripts', label: 'Scripts and scheduler', file: 'scripts', description: 'Scripts and scheduled tasks' },
  { key: 'other', label: 'Everything else', file: 'other', description: 'DNS, services, SNMP, NTP, identity and the rest' },
];

const PREFIXES: [string, RscSectionKey][] = [
  ['interface', 'interfaces'],
  ['interface wireless', 'wireless'],
  ['interface wifi', 'wireless'],
  ['interface wifiwave2', 'wireless'],
  ['caps-man', 'wireless'],
  // Tied to the hardware it was taken from (#560). Kept in step with backend/src/utils/rscRestore.ts.
  ['disk', 'hardware'],
  ['system routerboard', 'hardware'],
  ['ip address', 'addresses'],
  ['ipv6 address', 'addresses'],
  ['ip dhcp-server', 'dhcp-server'],
  ['ip pool', 'dhcp-server'],
  ['ipv6 dhcp-server', 'dhcp-server'],
  ['ipv6 pool', 'dhcp-server'],
  ['ip dhcp-server lease', 'dhcp-leases'],
  ['ipv6 dhcp-server binding', 'dhcp-leases'],
  ['routing', 'routing'],
  ['ip route', 'routing'],
  ['ipv6 route', 'routing'],
  ['ip vrf', 'routing'],
  ['ip firewall', 'firewall'],
  ['ipv6 firewall', 'firewall'],
  ['ip firewall address-list', 'address-lists'],
  ['ipv6 firewall address-list', 'address-lists'],
  ['user', 'users'],
  ['radius', 'users'],
  ['system script', 'scripts'],
  ['system scheduler', 'scripts'],
];

/** The section a menu path (`/ip firewall filter`) belongs to. */
export function sectionOf(path: string): RscSectionKey {
  const words = path.replace(/^\//, '').trim().split(/\s+/);
  let best: { len: number; key: RscSectionKey } = { len: 0, key: 'other' };
  for (const [prefix, key] of PREFIXES) {
    const len = prefix.split(' ').length;
    if (len > best.len && words.slice(0, len).join(' ') === prefix) best = { len, key };
  }
  return best.key;
}

export interface RscBlock {
  path: string;
  section: RscSectionKey;
  /** The block's lines, its path first. */
  lines: string[];
}

export interface SplitRsc {
  /** The comment lines before the first block (model, software ID). */
  header: string[];
  blocks: RscBlock[];
}

const BLOCK_START = /^\/[a-z0-9]/i;

export function splitRsc(text: string): SplitRsc {
  const header: string[] = [];
  const blocks: RscBlock[] = [];
  let current: RscBlock | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (BLOCK_START.test(line)) {
      const path = line.trim();
      current = { path, section: sectionOf(path), lines: [line] };
      blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    } else if (line.trim() !== '') {
      header.push(line);
    }
  }
  // Trailing blank lines belong to no block.
  for (const b of blocks) while (b.lines.length > 1 && b.lines[b.lines.length - 1].trim() === '') b.lines.pop();
  return { header, blocks };
}

/** Per section: its menu paths (once each, in order) and how many lines it has. */
export function sectionSummary(split: SplitRsc): Map<RscSectionKey, { paths: string[]; lines: number }> {
  const out = new Map<RscSectionKey, { paths: string[]; lines: number }>();
  for (const b of split.blocks) {
    const s = out.get(b.section) ?? { paths: [], lines: 0 };
    if (!s.paths.includes(b.path)) s.paths.push(b.path);
    s.lines += b.lines.length - 1;
    out.set(b.section, s);
  }
  return out;
}

/**
 * A script holding only the chosen sections, in the export's order, under the
 * original header and a line saying what it is.
 */
export function buildRsc(split: SplitRsc, sections: RscSectionKey[], note: string): string {
  const wanted = new Set(sections);
  const body = split.blocks.filter((b) => wanted.has(b.section)).flatMap((b) => b.lines);
  return [...split.header, `# ${note}`, ...body, ''].join('\n');
}
