/**
 * Who made an SNMP gateway, without I/O. sysObjectID starts with the maker's
 * IANA enterprise number (1.3.6.1.4.1.<n>), which names it for most firewalls
 * and routers. Linux and BSD systems running the stock agents (net-snmp,
 * bsnmpd) report the agent's number instead, and there the maker is only in
 * sysDescr, if anywhere. ENTITY-MIB, where the agent has it, gives the model,
 * serial number and firmware of the chassis.
 *
 * Numbers checked against https://www.iana.org/assignments/enterprise-numbers.txt.
 */

export const ENTERPRISES = '1.3.6.1.4.1';

const VENDORS: Record<number, string> = {
  9: 'Cisco', 11: 'HP', 171: 'D-Link', 311: 'Microsoft', 674: 'Dell', 890: 'Zyxel',
  1916: 'Extreme Networks', 1991: 'Brocade', 2011: 'Huawei', 2356: 'LANCOM', 2604: 'Sophos',
  2620: 'Check Point', 2636: 'Juniper', 3097: 'WatchGuard', 3224: 'Juniper', 3375: 'F5',
  4526: 'Netgear', 5951: 'Citrix', 6486: 'Alcatel-Lucent', 6574: 'Synology', 6876: 'VMware',
  7367: 'DrayTek', 8741: 'SonicWall', 10704: 'Barracuda', 11256: 'Stormshield', 11863: 'TP-Link',
  12356: 'Fortinet', 14823: 'Aruba', 14988: 'MikroTik', 20632: 'Barracuda', 20921: 'Hillstone',
  20992: 'Cradlepoint', 21067: 'Sophos', 23695: 'Peplink', 25053: 'Ruckus', 25461: 'Palo Alto Networks',
  25506: 'H3C', 27662: 'Peplink', 28557: 'Hillstone', 29671: 'Cisco Meraki', 30054: 'Untangle',
  30065: 'Arista', 30803: 'Vyatta', 35047: 'Sangfor', 41112: 'Ubiquiti', 42397: 'Grandstream', 43721: 'Sophos',
  44641: 'VyOS', 47196: 'HPE', 47565: 'Forcepoint', 48690: 'Teltonika', 55062: 'QNAP', 66510: 'OpenWrt',
};

/** The stock agents (net-snmp, its UCD-SNMP forerunner, FreeBSD's bsnmpd): they say nothing of the maker. */
const GENERIC_AGENTS = new Set([8072, 2021, 12325]);

/** Makers and products named in sysDescr, for systems on a stock agent. First match wins. */
const DESCRIPTIONS: { re: RegExp; vendor: string; product?: string | ((m: RegExpMatchArray) => string) }[] = [
  { re: /\bpfSense\b/i, vendor: 'Netgate', product: 'pfSense' },
  { re: /\bOPNsense\b/i, vendor: 'Deciso', product: 'OPNsense' },
  { re: /\bUniFi\s+([A-Za-z0-9-]+)/i, vendor: 'Ubiquiti', product: (m) => `UniFi ${m[1]}` },
  { re: /\bEdge(?:OS|Router)\b/i, vendor: 'Ubiquiti', product: 'EdgeRouter' },
  { re: /\bUbiquiti\b/i, vendor: 'Ubiquiti' },
  { re: /\bRouterOS\b/i, vendor: 'MikroTik', product: 'RouterOS' },
  { re: /\b(?:Sophos|SFOS)\b/i, vendor: 'Sophos' },
  { re: /\bOpenWrt\b/i, vendor: 'OpenWrt', product: 'OpenWrt' },
  { re: /\bVyOS\b/i, vendor: 'VyOS', product: 'VyOS' },
  { re: /\bIPFire\b/i, vendor: 'IPFire', product: 'IPFire' },
  { re: /\bFirewalla\b/i, vendor: 'Firewalla' },
  { re: /\bSynology\b/i, vendor: 'Synology' },
  { re: /\bWindows\b/i, vendor: 'Microsoft', product: 'Windows' },
];

export interface GatewayIdentity {
  /** The maker, when it can be told; null for a plain Linux or BSD box. */
  vendor: string | null;
  /** A product line named in sysDescr (pfSense, UniFi EFG). */
  product: string | null;
  /** ENTITY-MIB chassis model, serial number and software version. */
  model: string | null;
  serial: string | null;
  firmware: string | null;
  /** sysObjectID and the enterprise number in it: what a vendor pack would key on. */
  objectId: string | null;
  enterprise: number | null;
}

/** The enterprise number in a sysObjectID, or null when it isn't under 1.3.6.1.4.1. */
export function enterpriseOf(objectId: string | null | undefined): number | null {
  const oid = (objectId ?? '').replace(/^\./, '');
  if (!oid.startsWith(ENTERPRISES + '.')) return null;
  const n = Number(oid.slice(ENTERPRISES.length + 1).split('.')[0]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? '').replace(/\0+$/, '').trim();
  return t ? t.slice(0, 120) : null;
};

export function identify(
  objectId: string | null,
  description: string | null,
  entity: { model?: string | null; serial?: string | null; firmware?: string | null } = {},
): GatewayIdentity {
  const enterprise = enterpriseOf(objectId);
  let vendor = enterprise !== null && !GENERIC_AGENTS.has(enterprise) ? VENDORS[enterprise] ?? null : null;
  let product: string | null = null;
  const descr = description ?? '';
  for (const d of DESCRIPTIONS) {
    const m = descr.match(d.re);
    if (!m) continue;
    // A maker's own number outranks a name in the text (a Cisco box can mention Windows).
    if (vendor && vendor !== d.vendor) continue;
    vendor = d.vendor;
    product = typeof d.product === 'function' ? d.product(m) : d.product ?? null;
    break;
  }
  // A Huawei switch leaves ENTITY-MIB's model empty and puts it on the first
  // line of sysDescr instead: "S5735-L24T4X-A1", then the VRP banner (#607).
  const huaweiModel = vendor === 'Huawei' && !clean(entity.model)
    ? /^\s*([A-Za-z0-9][A-Za-z0-9-]{2,40})\s*[\r\n]/.exec(descr)?.[1] ?? null : null;
  return {
    vendor, product,
    model: clean(entity.model) ?? huaweiModel, serial: clean(entity.serial), firmware: clean(entity.firmware),
    objectId: clean(objectId)?.replace(/^\./, '') ?? null, enterprise,
  };
}
