/**
 * Which IPv4 DHCP server hands out an address (#683): the one whose address
 * pool covers it. A copy of backend/src/utils/dhcpServerFor.ts. A static lease added without a server went to every server
 * ("all"), and WinBox showed it under the first one, so a reservation made
 * from IPAM landed on the wrong VLAN's server.
 *
 * Pools are RouterOS `ranges`: comma-separated single addresses, ranges
 * (a-b) or prefixes (a/len). Returns the server's name when exactly one
 * enabled server matches (or exactly one server, if none is enabled), else null.
 */
type Row = Record<string, unknown>;

const toInt = (ip: string): number | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
};

export function rangesContain(ranges: string, address: string): boolean {
  const a = toInt(address);
  if (a === null) return false;
  for (const part of ranges.split(',').map((p) => p.trim()).filter(Boolean)) {
    if (part.includes('/')) {
      const [net, lenText] = part.split('/');
      const n = toInt(net);
      const len = Number(lenText);
      if (n === null || !Number.isInteger(len) || len < 0 || len > 32) continue;
      const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
      if (((a & mask) >>> 0) === ((n & mask) >>> 0)) return true;
    } else if (part.includes('-')) {
      const [lo, hi] = part.split('-').map(toInt);
      if (lo !== null && hi !== null && a >= lo && a <= hi) return true;
    } else if (toInt(part) === a) {
      return true;
    }
  }
  return false;
}

export function dhcpServerFor(address: string, servers: Row[], pools: Row[]): string | null {
  const poolHas = (name: unknown) => pools.some((p) => p.name === name && rangesContain(String(p.ranges ?? ''), address));
  const matches = servers.filter((s) => poolHas(s['address-pool']));
  const enabled = matches.filter((s) => String(s.disabled) !== 'true');
  const pick = enabled.length ? enabled : matches;
  return pick.length === 1 ? String(pick[0].name) : null;
}
