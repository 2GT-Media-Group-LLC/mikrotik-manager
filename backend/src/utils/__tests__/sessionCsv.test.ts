import { sessionCsvHeader, sessionCsvRows } from '../sessionCsv';
import type { SessionRow } from '../../services/sessionSearch';

const session: SessionRow = {
  id: 1, device_id: 1, device_name: 'edge', exporter: null, protocol: 6, client_addr: '192.0.2.10', client_port: 51000,
  server_addr: '198.51.100.20', server_port: 443, client_nat_addr: '203.0.113.5', client_nat_port: 61000, server_nat_addr: null, server_nat_port: null,
  client_mac: '02:00:00:00:00:01', client_name: '=cmd|calc', app: 'HTTPS', started_at: new Date('2026-12-01T10:00:00Z'), ended_at: new Date('2026-12-01T10:01:30.400Z'),
  bytes_out: 100, bytes_in: 2000, packets_out: 2, packets_in: 3, flags_out: 0x12, flags_in: null, end_reason: 'reset-server',
  server_name: 'www.example.com', server_client_name: null, server_client_mac: null,
};

describe('the sessions CSV (#751)', () => {
  const cells = (line: string) => line.trim().replace(/^\uFEFF/, '').slice(1, -1).split('","');

  it('has a value under each header', () => {
    const row = Object.fromEntries(cells(sessionCsvHeader()).map((h, i) => [h, cells(sessionCsvRows([session]))[i]]));
    expect(row).toEqual({
      ended_utc: '2026-12-01 10:01:30', started_utc: '2026-12-01 10:00:00', duration_seconds: '90', device: 'edge',
      client_address: '192.0.2.10', client_port: '51000', client_name: "'=cmd|calc", client_mac: '02:00:00:00:00:01', client_nat_address: '203.0.113.5', client_nat_port: '61000',
      server_address: '198.51.100.20', server_port: '443', server_name: 'www.example.com', server_nat_address: '', server_nat_port: '',
      protocol: 'TCP', application: 'HTTPS', bytes_sent: '100', bytes_received: '2000', packets_sent: '2', packets_received: '3',
      client_tcp_flags: 'SA', server_tcp_flags: '', ending: 'Reset by server',
    });
  });

  it('starts with a byte order mark, for Excel', () => expect(sessionCsvHeader().charCodeAt(0)).toBe(0xfeff));
});
