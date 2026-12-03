/**
 * A router's ARP table read over SNMP, as MAC → IPv4 address (client IPs
 * from a gateway that isn't a MikroTik). Two tables say the same thing:
 *
 *   ipNetToMediaPhysAddress     1.3.6.1.2.1.4.22.1.2.<ifIndex>.<a>.<b>.<c>.<d>   (RFC 1213, everywhere)
 *   ipNetToPhysicalPhysAddress  1.3.6.1.2.1.4.35.1.4.<ifIndex>.<type>.<len>.<addr…>  (RFC 4293)
 *
 * Both are read; entries that aren't a unicast MAC for an IPv4 address are
 * left out.
 */
export const IP_NET_TO_MEDIA_PHYS = '1.3.6.1.2.1.4.22.1.2';
export const IP_NET_TO_PHYSICAL_PHYS = '1.3.6.1.2.1.4.35.1.4';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The MAC as aa:bb:cc:dd:ee:ff, or null for an empty, broadcast or multicast one. */
export function macFromBytes(value: Buffer | Uint8Array | string | null | undefined): string | null {
  if (value == null) return null;
  const bytes = typeof value === 'string' ? Buffer.from(value, 'binary') : Buffer.from(value);
  if (bytes.length !== 6) return null;
  if (bytes.every((b) => b === 0) || bytes.every((b) => b === 0xff)) return null;
  if (bytes[0] & 0x01) return null; // multicast (and broadcast)
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(':');
}

function ipv4(parts: string[]): string | null {
  const s = parts.join('.');
  const m = IPV4.exec(s);
  if (!m || m.slice(1).some((o) => Number(o) > 255)) return null;
  return s;
}

/** The IPv4 address an ARP row's OID is for, or null when it is another family or malformed. */
export function ipFromArpOid(oid: string): string | null {
  if (oid.startsWith(`${IP_NET_TO_MEDIA_PHYS}.`)) {
    const rest = oid.slice(IP_NET_TO_MEDIA_PHYS.length + 1).split('.');
    return rest.length === 5 ? ipv4(rest.slice(1)) : null;
  }
  if (oid.startsWith(`${IP_NET_TO_PHYSICAL_PHYS}.`)) {
    const rest = oid.slice(IP_NET_TO_PHYSICAL_PHYS.length + 1).split('.');
    // ifIndex, address type (1 = IPv4), then the length and the address;
    // some agents leave the length out.
    if (rest.length < 6 || rest[1] !== '1') return null;
    if (rest.length === 7 && rest[2] === '4') return ipv4(rest.slice(3));
    if (rest.length === 6) return ipv4(rest.slice(2));
    return null;
  }
  return null;
}

/** MAC → IPv4 from the rows of either table. A MAC with several addresses keeps the last one read. */
export function arpMap(rows: { oid: string; value: Buffer | Uint8Array | string | null }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    const ip = ipFromArpOid(r.oid);
    const mac = macFromBytes(r.value);
    if (ip && mac && !ip.startsWith('127.') && !ip.startsWith('169.254.') && ip !== '0.0.0.0') out.set(mac, ip);
  }
  return out;
}
