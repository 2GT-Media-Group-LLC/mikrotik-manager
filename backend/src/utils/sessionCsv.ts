// The Sessions page's CSV export (#751): one row per session, as the page
// shows it, with the addresses and ports in columns of their own.
import { csvLine } from './csvSafe';
import type { SessionRow } from '../services/sessionSearch';

const PROTOCOLS: Record<number, string> = { 1: 'ICMP', 6: 'TCP', 17: 'UDP', 47: 'GRE', 50: 'ESP', 58: 'ICMPv6' };
const ENDINGS: Record<string, string> = {
  fin: 'Closed', 'reset-client': 'Reset by client', 'reset-server': 'Reset by server', 'no-reply': 'No reply', 'aged-out': 'Aged out',
};
const FLAGS: [number, string][] = [[0x02, 'S'], [0x10, 'A'], [0x08, 'P'], [0x01, 'F'], [0x04, 'R'], [0x20, 'U']];

/** A time a spreadsheet reads as one, which it doesn't with ISO's T and Z. In UTC, as the header says. */
const utc = (d: Date) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const flags = (f: number | null) => (f == null ? '' : FLAGS.filter(([bit]) => f & bit).map(([, l]) => l).join(''));

const COLUMNS: [string, (s: SessionRow) => unknown][] = [
  ['ended_utc', (s) => utc(s.ended_at)],
  ['started_utc', (s) => utc(s.started_at)],
  ['duration_seconds', (s) => Math.max(0, Math.round((new Date(s.ended_at).getTime() - new Date(s.started_at).getTime()) / 1000))],
  ['device', (s) => s.device_name ?? s.exporter],
  ['client_address', (s) => s.client_addr],
  ['client_port', (s) => s.client_port],
  ['client_name', (s) => s.client_name],
  ['client_mac', (s) => s.client_mac],
  ['client_nat_address', (s) => s.client_nat_addr],
  ['client_nat_port', (s) => s.client_nat_port],
  ['server_address', (s) => s.server_addr],
  ['server_port', (s) => s.server_port],
  ['server_name', (s) => s.server_client_name ?? s.server_name],
  ['server_nat_address', (s) => s.server_nat_addr],
  ['server_nat_port', (s) => s.server_nat_port],
  ['protocol', (s) => PROTOCOLS[s.protocol] ?? s.protocol],
  ['application', (s) => s.app],
  ['bytes_sent', (s) => s.bytes_out],
  ['bytes_received', (s) => s.bytes_in],
  ['packets_sent', (s) => s.packets_out],
  ['packets_received', (s) => s.packets_in],
  ['client_tcp_flags', (s) => flags(s.flags_out)],
  ['server_tcp_flags', (s) => flags(s.flags_in)],
  ['ending', (s) => ENDINGS[s.end_reason] ?? s.end_reason],
];

/** The header line. It starts with a byte order mark, or Excel reads names with accents as something else. */
export const sessionCsvHeader = (): string => `\uFEFF${csvLine(COLUMNS.map(([name]) => name))}`;
export const sessionCsvRows = (rows: SessionRow[]): string => rows.map((s) => csvLine(COLUMNS.map(([, value]) => value(s)))).join('');
