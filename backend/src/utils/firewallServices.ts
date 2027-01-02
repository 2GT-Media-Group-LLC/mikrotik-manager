// The application behind a port in Firewall Logs (#415), for searching and
// sorting by it on the server. The page has the same table and rules
// (frontend/src/utils/portServices.ts); a test keeps the two in step.

type ServiceProto = 'tcp' | 'udp' | 'both';
interface PortService { port: number; to?: number; protocol: ServiceProto; name: string }

const TABLE: [number, ServiceProto, string][] = [
  [7, 'both', 'ECHO'], [20, 'tcp', 'FTP-DATA'], [21, 'tcp', 'FTP'], [22, 'tcp', 'SSH'], [23, 'tcp', 'TELNET'],
  [25, 'tcp', 'SMTP'], [43, 'tcp', 'WHOIS'], [49, 'both', 'TACACS'], [53, 'both', 'DNS'],
  [67, 'udp', 'BOOTPS'], [68, 'udp', 'BOOTPC'], [69, 'udp', 'TFTP'], [80, 'tcp', 'HTTP'], [88, 'both', 'KERBEROS'],
  [110, 'tcp', 'POP3'], [111, 'both', 'SUNRPC'], [119, 'tcp', 'NNTP'], [123, 'udp', 'NTP'], [135, 'both', 'EPMAP'],
  [137, 'udp', 'NETBIOS-NS'], [138, 'udp', 'NETBIOS-DGM'], [139, 'tcp', 'NETBIOS-SSN'], [143, 'tcp', 'IMAP'],
  [161, 'udp', 'SNMP'], [162, 'udp', 'SNMP-TRAP'], [179, 'tcp', 'BGP'], [389, 'both', 'LDAP'],
  [443, 'both', 'HTTPS'], [445, 'tcp', 'MICROSOFT-DS'], [464, 'both', 'KPASSWD'], [465, 'tcp', 'SUBMISSIONS'],
  [500, 'udp', 'ISAKMP'], [514, 'udp', 'SYSLOG'], [515, 'tcp', 'PRINTER'], [520, 'udp', 'RIP'], [521, 'udp', 'RIPNG'],
  [546, 'udp', 'DHCPV6-CLIENT'], [547, 'udp', 'DHCPV6-SERVER'], [554, 'both', 'RTSP'], [587, 'tcp', 'SUBMISSION'],
  [631, 'tcp', 'IPP'], [636, 'tcp', 'LDAPS'], [646, 'both', 'LDP'], [853, 'both', 'DOMAIN-S'], [873, 'tcp', 'RSYNC'],
  [989, 'tcp', 'FTPS-DATA'], [990, 'tcp', 'FTPS'], [993, 'tcp', 'IMAPS'], [995, 'tcp', 'POP3S'],
  [1080, 'tcp', 'SOCKS'], [1194, 'both', 'OPENVPN'], [1433, 'tcp', 'MS-SQL-S'], [1701, 'udp', 'L2TP'],
  [1723, 'tcp', 'PPTP'], [1812, 'udp', 'RADIUS'], [1813, 'udp', 'RADIUS-ACCT'], [1883, 'tcp', 'MQTT'],
  [1900, 'udp', 'SSDP'], [2000, 'tcp', 'BTEST'], [2049, 'both', 'NFS'], [2055, 'udp', 'NETFLOW'],
  [3128, 'tcp', 'SQUID'], [3306, 'tcp', 'MYSQL'], [3389, 'both', 'RDP'], [3478, 'both', 'STUN'],
  [3799, 'udp', 'RADIUS-DYNAUTH'], [4500, 'udp', 'IPSEC-NAT-T'], [4789, 'udp', 'VXLAN'], [5060, 'both', 'SIP'],
  [5061, 'tcp', 'SIPS'], [5246, 'udp', 'CAPWAP-CONTROL'], [5247, 'udp', 'CAPWAP-DATA'], [5353, 'udp', 'MDNS'],
  [5355, 'udp', 'LLMNR'], [5432, 'tcp', 'POSTGRESQL'], [5678, 'udp', 'MNDP'], [5900, 'tcp', 'VNC'],
  [6081, 'udp', 'GENEVE'], [6379, 'tcp', 'REDIS'], [6514, 'tcp', 'SYSLOG-TLS'], [8080, 'tcp', 'HTTP-ALT'],
  [8291, 'tcp', 'WINBOX'], [8443, 'tcp', 'HTTPS-ALT'], [8728, 'tcp', 'API'], [8729, 'tcp', 'API-SSL'],
  [8883, 'tcp', 'SECURE-MQTT'], [9100, 'tcp', 'JETDIRECT'], [10050, 'tcp', 'ZABBIX-AGENT'],
  [10051, 'tcp', 'ZABBIX-TRAPPER'], [13231, 'udp', 'WIREGUARD'], [20561, 'udp', 'MAC-WINBOX'], [51820, 'udp', 'WIREGUARD'],
];

/**
 * Application names by "tcp/443", from the built-in table with the saved
 * entries (`firewall_log_services`) laid over it: a saved single port names
 * itself over a range, and a narrower range over a wider one.
 */
export function serviceNames(saved: unknown): Map<string, string> {
  const ok = (Array.isArray(saved) ? saved : []).filter((s): s is PortService =>
    !!s && typeof s === 'object' && Number.isInteger(s.port) && s.port >= 1 && s.port <= 65535
    && (s.to === undefined || (Number.isInteger(s.to) && s.to >= s.port && s.to <= 65535))
    && ['tcp', 'udp', 'both'].includes(s.protocol) && typeof s.name === 'string' && s.name.length > 0);
  const width = (s: PortService) => (s.to ?? s.port) - s.port;
  const names = new Map<string, string>();
  for (const s of [...TABLE.map(([port, protocol, name]): PortService => ({ port, protocol, name })), ...ok.sort((a, b) => width(b) - width(a))]) {
    for (let port = s.port; port <= (s.to ?? s.port); port++) {
      if (s.protocol !== 'udp') names.set(`tcp/${port}`, s.name);
      if (s.protocol !== 'tcp') names.set(`udp/${port}`, s.name);
    }
  }
  return names;
}
