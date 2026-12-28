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
 *   HOST-RESOURCES-MIB       hrProcessorLoad 1.3.6.1.2.1.25.3.3.1.2 (CPU where UCD isn't there),
 *                            hrStorageTable 1.3.6.1.2.1.25.2.3.1 (memory where UCD isn't there: the
 *                            hrStorageRam row's .4 allocation units, .5 size, .6 used)
 *   UCD-SNMP lmSensors       1.3.6.1.4.1.2021.13.16: .2 temperatures (millidegrees), .3 fans (rpm);
 *                            each table's .1.2 name and .1.3 value
 *   ENTITY-MIB               entPhysicalTable 1.3.6.1.2.1.47.1.1.1.1: the chassis row (.5 class 3)'s
 *                            .13 model, .11 serial, .10 software version
 *   The maker's own MIB      an access point's radios and SSIDs (snmpWireless.ts), and the model and
 *                            firmware where ENTITY-MIB has none
 *   HUAWEI-ENTITY-EXTEND-MIB hwEntityStateTable 1.3.6.1.4.1.2011.5.25.31.1.1.1.1, per board: .5 CPU %,
 *                            .7 memory %, .9 memory size in bytes, .11 temperature °C (#607, Flavio's
 *                            switch). CPU, memory and temperatures where the standard MIBs have none.
 */
import { identify, type GatewayIdentity } from './snmpVendors';
import { unifiWireless, unifiSystem, grandstreamWireless, grandstreamModel, type SnmpWireless } from './snmpWireless';

export const SYSTEM = '1.3.6.1.2.1.1';
export const IF_TABLE = '1.3.6.1.2.1.2.2.1';
export const IF_X_TABLE = '1.3.6.1.2.1.31.1.1.1';
export const UCD_CPU_IDLE = '1.3.6.1.4.1.2021.11.11.0';
export const UCD_MEM = '1.3.6.1.4.1.2021.4';
export const UCD_LOAD = '1.3.6.1.4.1.2021.10.1.3';
export const HR_PROCESSOR_LOAD = '1.3.6.1.2.1.25.3.3.1.2';
export const HR_STORAGE = '1.3.6.1.2.1.25.2.3.1';
export const HR_STORAGE_RAM = '1.3.6.1.2.1.25.2.1.2';
export const LM_SENSORS = '1.3.6.1.4.1.2021.13.16';
export const ENT_PHYSICAL = '1.3.6.1.2.1.47.1.1.1.1';
export const ENT_CLASS_CHASSIS = 3;
export const HUAWEI_ENTERPRISE = 2011;
export const HUAWEI_ENTITY_STATE = '1.3.6.1.4.1.2011.5.25.31.1.1.1.1';
/** The columns read: CPU %, memory %, memory size, temperature. */
export const HUAWEI_ENTITY_COLUMNS = [5, 7, 9, 11] as const;

/**
 * A Huawei device's boards (#607): CPU and memory averaged over the boards
 * that have them (one, or each member of a stack), the memory summed, and each
 * board's temperature named from ENTITY-MIB. Empty for anything else.
 */
export function huaweiHealth(rows: { oid: string; value: unknown }[]): {
  cpuPct: number | null; memPct: number | null; memTotalKb: number | null; temperatures: { name: string; celsius: number }[];
} {
  const boards = new Map<string, Record<number, number>>();
  const base = HUAWEI_ENTITY_STATE + '.';
  for (const r of rows) {
    if (!r.oid.startsWith(base)) continue;
    const [col, idx] = r.oid.slice(base.length).split('.');
    const n = Number(Buffer.isBuffer(r.value) ? r.value.toString() : r.value);
    if (!idx || !Number.isFinite(n)) continue;
    const b = boards.get(idx) ?? {};
    b[Number(col)] = n;
    boards.set(idx, b);
  }
  // A board with no memory of its own (a fan, a power supply, a port card) reports zeros.
  const brains = [...boards.values()].filter((b) => (b[9] ?? 0) > 0 || (b[7] ?? 0) > 0);
  const avg = (col: number) => {
    const v = brains.map((b) => b[col]).filter((x): x is number => x !== undefined && x >= 0 && x <= 100);
    return v.length ? Math.round(v.reduce((a, c) => a + c, 0) / v.length) : null;
  };
  const size = brains.reduce((a, b) => a + (b[9] ?? 0), 0);
  const name = (idx: string) => {
    const r = rows.find((x) => x.oid === `${ENT_PHYSICAL}.7.${idx}`);
    const t = r ? (Buffer.isBuffer(r.value) ? r.value.toString('utf8') : String(r.value)).trim() : '';
    return t || `Board ${idx}`;
  };
  const temperatures = [...boards.entries()]
    .filter(([, b]) => (b[11] ?? 0) > 0 && b[11] < 150)
    .map(([idx, b]) => ({ name: name(idx), celsius: b[11] }));
  return { cpuPct: avg(5), memPct: avg(7), memTotalKb: size > 0 ? Math.round(size / 1024) : null, temperatures };
}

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
  /** The port's own MAC, where it reports one; missing on a read before 1.2.0-rc.7. */
  mac?: string;
}

export interface GatewayStatus {
  system: { name: string | null; description: string | null; uptimeSec: number | null; location: string | null; contact: string | null; objectId: string | null };
  identity: GatewayIdentity;
  interfaces: GatewayInterface[];
  cpuPct: number | null;
  memPct: number | null;
  memTotalKb: number | null;
  load: [number, number, number] | null;
  /** Sensors that read something: a 0 is a sensor the board doesn't have. */
  temperatures: { name: string; celsius: number }[];
  fans: { name: string; rpm: number }[];
  /** An access point's radios and SSIDs, where its maker's MIB has them; missing on a read before 1.2.0-beta.46. */
  wireless?: SnmpWireless | null;
}

type Row = { oid: string; value: unknown };

const text = (v: unknown): string => (Buffer.isBuffer(v) ? v.toString('utf8') : String(v ?? '')).replace(/\0+$/, '').trim();
const num = (v: unknown): number | null => {
  if (v == null) return null;
  const n = Buffer.isBuffer(v) ? Number(text(v)) : typeof v === 'bigint' ? Number(v) : Number(v);
  return Number.isFinite(n) ? n : null;
};
/** ifPhysAddress: six bytes, or empty on a port without one. */
const macText = (v: unknown): string | undefined =>
  (Buffer.isBuffer(v) && v.length === 6 && v.some((b) => b !== 0) ? [...v].map((b) => b.toString(16).padStart(2, '0')).join(':').toUpperCase() : undefined);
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
      if (col === '6') x.mac = macText(r.value);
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
        ...(x.mac ? { mac: x.mac } : {}),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  const idle = num(by.get(UCD_CPU_IDLE));
  const hr = rows.filter((r) => r.oid.startsWith(HR_PROCESSOR_LOAD + '.')).map((r) => num(r.value)).filter((n): n is number => n !== null);
  let cpuPct = idle !== null ? Math.max(0, Math.min(100, 100 - idle)) : hr.length ? Math.round(hr.reduce((a, b) => a + b, 0) / hr.length) : null;
  let total = num(by.get(`${UCD_MEM}.5.0`));
  const avail = num(by.get(`${UCD_MEM}.6.0`));
  const buffers = num(by.get(`${UCD_MEM}.14.0`)) ?? 0;
  const cached = num(by.get(`${UCD_MEM}.15.0`)) ?? 0;
  // Linux counts buffers and cache as used; they're free for the taking.
  let memPct = total && avail !== null ? Math.max(0, Math.min(100, Math.round(((total - avail - buffers - cached) / total) * 100))) : null;
  if (memPct === null) {
    // HOST-RESOURCES: Windows, BSD, and appliances without UCD. Sizes are in allocation units.
    const ram = rows.find((r) => r.oid.startsWith(`${HR_STORAGE}.2.`) && String(r.value).replace(/^\./, '') === HR_STORAGE_RAM);
    const idx = ram?.oid.slice(`${HR_STORAGE}.2.`.length);
    const units = idx ? num(by.get(`${HR_STORAGE}.4.${idx}`)) : null;
    const size = idx ? num(by.get(`${HR_STORAGE}.5.${idx}`)) : null;
    const used = idx ? num(by.get(`${HR_STORAGE}.6.${idx}`)) : null;
    if (units && size && used !== null) {
      memPct = Math.max(0, Math.min(100, Math.round((used / size) * 100)));
      total = Math.round((size * units) / 1024);
    }
  }
  const loads = [1, 2, 3].map((i) => num(by.get(`${UCD_LOAD}.${i}`)));
  const uptime = num(sys(3));
  const objectId = sys(2) != null ? text(sys(2)).replace(/^\./, '') || null : null;
  const description = text(sys(1)) || null;

  const sensors = (table: number) => {
    const names = new Map<string, string>();
    const values: { idx: string; v: number }[] = [];
    const base = `${LM_SENSORS}.${table}.1.`;
    for (const r of rows) {
      if (!r.oid.startsWith(base)) continue;
      const [col, idx] = r.oid.slice(base.length).split('.');
      if (col === '2') names.set(idx, text(r.value));
      if (col === '3') { const v = num(r.value); if (v) values.push({ idx, v }); }
    }
    return values.map((x) => ({ name: names.get(x.idx) || `#${x.idx}`, v: x.v }));
  };
  let temperatures = sensors(2).map((x) => ({ name: x.name, celsius: Math.round(x.v / 100) / 10 }))
    // A reading past 150 °C is a sensor reporting something else, not a temperature.
    .filter((t) => t.celsius > 0 && t.celsius < 150);
  const fans = sensors(3).map((x) => ({ name: x.name, rpm: x.v }));
  // Huawei's own board table, where the standard MIBs left something out (#607).
  const hw = huaweiHealth(rows);
  if (cpuPct === null) cpuPct = hw.cpuPct;
  if (memPct === null && hw.memPct !== null) { memPct = hw.memPct; total = hw.memTotalKb; }
  if (!temperatures.length) temperatures = hw.temperatures;

  // The chassis: the first entPhysicalTable row of class chassis.
  const chassis = rows
    .filter((r) => r.oid.startsWith(`${ENT_PHYSICAL}.5.`) && num(r.value) === ENT_CLASS_CHASSIS)
    .map((r) => r.oid.slice(`${ENT_PHYSICAL}.5.`.length))
    .sort((a, b) => Number(a) - Number(b))[0];
  const ent = (col: number) => (chassis ? text(by.get(`${ENT_PHYSICAL}.${col}.${chassis}`)) || null : null);
  const own = unifiSystem(rows);
  // A Grandstream access point says who made it only in its own MIB (#607).
  const gwn = grandstreamModel(rows);
  const id = identify(objectId, description, { model: ent(13) ?? own.model ?? gwn, serial: ent(11), firmware: ent(10) ?? own.firmware });
  if (gwn && !id.vendor) id.vendor = 'Grandstream';

  return {
    system: {
      description, uptimeSec: uptime !== null ? Math.floor(uptime / 100) : null,
      contact: text(sys(4)) || null, name: text(sys(5)) || null, location: text(sys(6)) || null, objectId,
    },
    identity: id,
    interfaces, cpuPct, memPct, memTotalKb: total,
    load: loads.every((l) => l !== null) ? (loads as [number, number, number]) : null,
    temperatures, fans,
    wireless: unifiWireless(rows) ?? grandstreamWireless(rows),
  };
}
