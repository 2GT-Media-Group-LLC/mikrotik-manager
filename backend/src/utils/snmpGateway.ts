/**
 * An SNMP gateway's status (any brand), without I/O: system information,
 * interfaces with traffic rates, and CPU and memory, from standard MIBs
 * every router or firewall agent answers. The ones that don't (no UCD-SNMP,
 * say) just leave that part empty.
 *
 *   SNMPv2-MIB system        1.3.6.1.2.1.1.{1,3,4,5,6}.0
 *   IF-MIB ifTable           ifDescr .2.2.1.2, ifAdminStatus .7, ifOperStatus .8, ifInErrors .14, ifOutErrors .20
 *   IF-MIB ifXTable          ifName .31.1.1.1.1, ifHCInOctets .6, ifHCOutOctets .10, ifHighSpeed .15, ifAlias .18
 *   UCD-SNMP                 ssCpuIdle 1.3.6.1.4.1.2021.11.11.0, memTotalReal .4.5.0, memAvailReal .4.6.0,
 *                            memBuffer .4.14.0, memCached .4.15.0, laLoad .10.1.3.{1,2,3}
 *   HOST-RESOURCES-MIB       hrProcessorLoad 1.3.6.1.2.1.25.3.3.1.2 (CPU where UCD isn't there)
 */

export const SYSTEM = '1.3.6.1.2.1.1';
export const IF_TABLE = '1.3.6.1.2.1.2.2.1';
export const IF_X_TABLE = '1.3.6.1.2.1.31.1.1.1';
export const UCD_CPU_IDLE = '1.3.6.1.4.1.2021.11.11.0';
export const UCD_MEM = '1.3.6.1.4.1.2021.4';
export const UCD_LOAD = '1.3.6.1.4.1.2021.10.1.3';
export const HR_PROCESSOR_LOAD = '1.3.6.1.2.1.25.3.3.1.2';

export interface GatewayInterface {
  index: string;
  name: string;
  alias: string | null;
  up: boolean;
  /** Administratively off. */
  disabled: boolean;
  speedMbps: number | null;
  inOctets: string | null;
  outOctets: string | null;
  inErrors: number | null;
  outErrors: number | null;
  /** Bits a second since the previous read; null on the first read or after a counter reset. */
  rxBps: number | null;
  txBps: number | null;
}

export interface GatewayStatus {
  system: { name: string | null; description: string | null; uptimeSec: number | null; location: string | null; contact: string | null };
  interfaces: GatewayInterface[];
  cpuPct: number | null;
  memPct: number | null;
  memTotalKb: number | null;
  load: [number, number, number] | null;
}

type Row = { oid: string; value: unknown };

const text = (v: unknown): string => (Buffer.isBuffer(v) ? v.toString('utf8') : String(v ?? '')).replace(/\0+$/, '').trim();
const num = (v: unknown): number | null => {
  if (v == null) return null;
  const n = Buffer.isBuffer(v) ? Number(text(v)) : typeof v === 'bigint' ? Number(v) : Number(v);
  return Number.isFinite(n) ? n : null;
};
/** A Counter64 arrives as a Buffer of up to 8 bytes (net-snmp), or a number. */
export function counter64(v: unknown): bigint | null {
  if (v == null) return null;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? BigInt(Math.trunc(v)) : null;
  if (Buffer.isBuffer(v)) {
    if (v.length > 8) return null;
    let n = 0n;
    for (const b of v) n = (n << 8n) | BigInt(b);
    return n;
  }
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  return null;
}

/**
 * The status from the walked rows; `prev` (the last read's interfaces and
 * when) gives the rates. A counter that went down (a reboot, a wrap we can't
 * tell apart) gives no rate rather than a wild one.
 */
export function gatewayStatus(rows: Row[], prev: { at: number; interfaces: GatewayInterface[] } | null, now = Date.now()): GatewayStatus {
  const by = new Map(rows.map((r) => [r.oid, r.value]));
  const sys = (n: number) => by.get(`${SYSTEM}.${n}.0`);
  const ifs = new Map<string, Partial<GatewayInterface> & { index: string }>();
  const at = (idx: string) => { let r = ifs.get(idx); if (!r) { r = { index: idx }; ifs.set(idx, r); } return r; };
  for (const r of rows) {
    if (r.oid.startsWith(IF_TABLE + '.')) {
      const [col, idx] = r.oid.slice(IF_TABLE.length + 1).split('.');
      if (!idx) continue;
      const x = at(idx);
      if (col === '2') x.name ??= text(r.value);
      if (col === '7') x.disabled = num(r.value) === 2;
      if (col === '8') x.up = num(r.value) === 1;
      if (col === '14') x.inErrors = num(r.value);
      if (col === '20') x.outErrors = num(r.value);
    } else if (r.oid.startsWith(IF_X_TABLE + '.')) {
      const [col, idx] = r.oid.slice(IF_X_TABLE.length + 1).split('.');
      if (!idx) continue;
      const x = at(idx);
      if (col === '1' && text(r.value)) x.name = text(r.value);
      if (col === '6') x.inOctets = counter64(r.value)?.toString() ?? null;
      if (col === '10') x.outOctets = counter64(r.value)?.toString() ?? null;
      if (col === '15') x.speedMbps = num(r.value) || null;
      if (col === '18') x.alias = text(r.value) || null;
    }
  }
  const seconds = prev ? (now - prev.at) / 1000 : 0;
  const rate = (cur: string | null | undefined, old: string | null | undefined): number | null => {
    if (!prev || seconds < 10 || cur == null || old == null) return null;
    const d = BigInt(cur) - BigInt(old);
    return d < 0n ? null : Math.round((Number(d) * 8) / seconds);
  };
  const interfaces: GatewayInterface[] = [...ifs.values()]
    .filter((x) => x.name && x.name !== 'lo')
    .map((x) => {
      const old = prev?.interfaces.find((p) => p.index === x.index);
      return {
        index: x.index, name: x.name!, alias: x.alias ?? null, up: !!x.up, disabled: !!x.disabled,
        speedMbps: x.speedMbps ?? null, inOctets: x.inOctets ?? null, outOctets: x.outOctets ?? null,
        inErrors: x.inErrors ?? null, outErrors: x.outErrors ?? null,
        rxBps: rate(x.inOctets, old?.inOctets), txBps: rate(x.outOctets, old?.outOctets),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  const idle = num(by.get(UCD_CPU_IDLE));
  const hr = rows.filter((r) => r.oid.startsWith(HR_PROCESSOR_LOAD + '.')).map((r) => num(r.value)).filter((n): n is number => n !== null);
  const cpuPct = idle !== null ? Math.max(0, Math.min(100, 100 - idle)) : hr.length ? Math.round(hr.reduce((a, b) => a + b, 0) / hr.length) : null;
  const total = num(by.get(`${UCD_MEM}.5.0`));
  const avail = num(by.get(`${UCD_MEM}.6.0`));
  const buffers = num(by.get(`${UCD_MEM}.14.0`)) ?? 0;
  const cached = num(by.get(`${UCD_MEM}.15.0`)) ?? 0;
  // Linux counts buffers and cache as used; they're free for the taking.
  const memPct = total && avail !== null ? Math.max(0, Math.min(100, Math.round(((total - avail - buffers - cached) / total) * 100))) : null;
  const loads = [1, 2, 3].map((i) => num(by.get(`${UCD_LOAD}.${i}`)));
  const uptime = num(sys(3));
  return {
    system: {
      description: text(sys(1)) || null, uptimeSec: uptime !== null ? Math.floor(uptime / 100) : null,
      contact: text(sys(4)) || null, name: text(sys(5)) || null, location: text(sys(6)) || null,
    },
    interfaces, cpuPct, memPct, memTotalKb: total,
    load: loads.every((l) => l !== null) ? (loads as [number, number, number]) : null,
  };
}
