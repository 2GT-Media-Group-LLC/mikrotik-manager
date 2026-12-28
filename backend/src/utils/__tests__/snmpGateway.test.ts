import {
  gatewayStatus, counter64, SYSTEM, IF_TABLE, IF_X_TABLE, UCD_CPU_IDLE, UCD_MEM, UCD_LOAD, HR_PROCESSOR_LOAD,
  HR_STORAGE, HR_STORAGE_RAM, LM_SENSORS, ENT_PHYSICAL, huaweiHealth,
} from '../snmpGateway';
import { identify } from '../snmpVendors';

const rows = (inOct: number, outOct: number) => [
  { oid: `${SYSTEM}.1.0`, value: Buffer.from('Linux 2GT-EFG 5.4') },
  { oid: `${SYSTEM}.3.0`, value: 360000 },
  { oid: `${SYSTEM}.5.0`, value: Buffer.from('2GT-EFG') },
  { oid: `${SYSTEM}.6.0`, value: Buffer.from('Garage') },
  { oid: `${IF_TABLE}.2.1`, value: Buffer.from('lo') },
  { oid: `${IF_TABLE}.2.3`, value: Buffer.from('eth0') },
  { oid: `${IF_TABLE}.7.3`, value: 1 },
  { oid: `${IF_TABLE}.8.3`, value: 1 },
  { oid: `${IF_TABLE}.14.3`, value: 2 },
  { oid: `${IF_X_TABLE}.1.3`, value: Buffer.from('eth0') },
  { oid: `${IF_X_TABLE}.6.3`, value: Buffer.from([0, 0, 0, 0, 0, 0, (inOct >> 8) & 255, inOct & 255]) },
  { oid: `${IF_X_TABLE}.10.3`, value: outOct },
  { oid: `${IF_X_TABLE}.15.3`, value: 1000 },
  { oid: `${IF_X_TABLE}.18.3`, value: Buffer.from('WAN') },
  { oid: UCD_CPU_IDLE, value: 93 },
  { oid: `${UCD_MEM}.5.0`, value: 16_000_000 },
  { oid: `${UCD_MEM}.6.0`, value: 10_000_000 },
  { oid: `${UCD_MEM}.14.0`, value: 1_000_000 },
  { oid: `${UCD_MEM}.15.0`, value: 1_000_000 },
  { oid: `${UCD_LOAD}.1`, value: Buffer.from('0.50') },
  { oid: `${UCD_LOAD}.2`, value: Buffer.from('0.40') },
  { oid: `${UCD_LOAD}.3`, value: Buffer.from('0.30') },
];

describe('SNMP gateway status', () => {
  it('reads system, interfaces, CPU and memory', () => {
    const s = gatewayStatus(rows(1000, 5000), null);
    expect(s.system).toEqual({ description: 'Linux 2GT-EFG 5.4', uptimeSec: 3600, contact: null, name: '2GT-EFG', location: 'Garage', objectId: null });
    expect(s.interfaces).toHaveLength(1);
    expect(s.interfaces[0]).toMatchObject({ name: 'eth0', alias: 'WAN', up: true, disabled: false, speedMbps: 1000, inErrors: 2, inOctets: '1000', outOctets: '5000', rxBps: null });
    expect(s.cpuPct).toBe(7);
    expect(s.memPct).toBe(25);
    expect(s.load).toEqual([0.5, 0.4, 0.3]);
  });

  it('keeps a port’s own MAC, and none where it reports none (#729)', () => {
    const mac = (value: Buffer) => gatewayStatus([...rows(1, 1), { oid: `${IF_TABLE}.6.3`, value }], null).interfaces[0]!;
    expect(mac(Buffer.from([2, 0, 0, 0, 0xab, 1])).mac).toBe('02:00:00:00:AB:01');
    for (const none of [Buffer.alloc(0), Buffer.alloc(6)]) expect(mac(none)).not.toHaveProperty('mac');
  });

  it('gives rates from the previous read, none after a counter reset', () => {
    const first = gatewayStatus(rows(1000, 5000), null, 0);
    const second = gatewayStatus(rows(13500, 105000), { at: 0, interfaces: first.interfaces }, 100_000);
    expect(second.interfaces[0].rxBps).toBe(1000);   // 12,500 bytes in 100 s
    expect(second.interfaces[0].txBps).toBe(8000);
    const reset = gatewayStatus(rows(10, 10), { at: 0, interfaces: second.interfaces }, 200_000);
    expect(reset.interfaces[0].rxBps).toBeNull();
  });

  it('falls back to HOST-RESOURCES for CPU, and copes without either', () => {
    expect(gatewayStatus([{ oid: `${HR_PROCESSOR_LOAD}.196608`, value: 20 }, { oid: `${HR_PROCESSOR_LOAD}.196609`, value: 40 }], null).cpuPct).toBe(30);
    const none = gatewayStatus([], null);
    expect(none).toMatchObject({ cpuPct: null, memPct: null, load: null, interfaces: [] });
  });

  it('reads 64-bit counters', () => {
    expect(counter64(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]))).toBe(1n << 56n);
    expect(counter64(42)).toBe(42n);
    expect(counter64(Buffer.alloc(9))).toBeNull();
  });

  it('names the maker, model and serial number', () => {
    const efg = gatewayStatus([
      { oid: `${SYSTEM}.1.0`, value: Buffer.from('Ubiquiti UniFi EFG 6.1.7 Linux 5.15.72 cn9670') },
      { oid: `${SYSTEM}.2.0`, value: '1.3.6.1.4.1.8072.3.2.10' },
    ], null);
    expect(efg.identity).toMatchObject({ vendor: 'Ubiquiti', product: 'UniFi EFG', enterprise: 8072, objectId: '1.3.6.1.4.1.8072.3.2.10' });
    const forti = gatewayStatus([
      { oid: `${SYSTEM}.1.0`, value: Buffer.from('') },
      { oid: `${SYSTEM}.2.0`, value: '1.3.6.1.4.1.12356.101.1.60' },
      { oid: `${ENT_PHYSICAL}.5.2`, value: 9 },
      { oid: `${ENT_PHYSICAL}.5.1`, value: 3 },
      { oid: `${ENT_PHYSICAL}.13.1`, value: Buffer.from('FGT_60F') },
      { oid: `${ENT_PHYSICAL}.11.1`, value: Buffer.from('FGT60FTK0000000') },
      { oid: `${ENT_PHYSICAL}.10.1`, value: Buffer.from('v7.4.3') },
    ], null);
    expect(forti.identity).toMatchObject({ vendor: 'Fortinet', product: null, model: 'FGT_60F', serial: 'FGT60FTK0000000', firmware: 'v7.4.3', enterprise: 12356 });
  });

  it('reads memory from HOST-RESOURCES where UCD-SNMP is missing', () => {
    const s = gatewayStatus([
      { oid: `${HR_STORAGE}.2.1`, value: '1.3.6.1.2.1.25.2.1.4' },
      { oid: `${HR_STORAGE}.2.2`, value: HR_STORAGE_RAM },
      { oid: `${HR_STORAGE}.4.2`, value: 4096 },
      { oid: `${HR_STORAGE}.5.2`, value: 2_097_152 }, // 8 GiB in 4 KiB units
      { oid: `${HR_STORAGE}.6.2`, value: 524_288 },
    ], null);
    expect(s.memPct).toBe(25);
    expect(s.memTotalKb).toBe(8_388_608);
  });

  it('reads temperatures and fans, skipping sensors the board lacks', () => {
    const s = gatewayStatus([
      { oid: `${LM_SENSORS}.2.1.2.1`, value: Buffer.from('temp-CPU') },
      { oid: `${LM_SENSORS}.2.1.2.5`, value: Buffer.from('temp1') },
      { oid: `${LM_SENSORS}.2.1.3.1`, value: 83250 },
      { oid: `${LM_SENSORS}.2.1.3.5`, value: 0 },
      { oid: `${LM_SENSORS}.3.1.2.1`, value: Buffer.from('fan-Fan1') },
      { oid: `${LM_SENSORS}.3.1.3.1`, value: 3643 },
    ], null);
    expect(s.temperatures).toEqual([{ name: 'temp-CPU', celsius: 83.3 }]);
    expect(s.fans).toEqual([{ name: 'fan-Fan1', rpm: 3643 }]);
  });
});

describe('Huawei boards (#607, Flavio)', () => {
  /** The fixture's lines as net-snmp gives them: strings as bytes, integers as numbers. */
  function walkRows(file: string): { oid: string; value: unknown }[] {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const text: string = require('fs').readFileSync(require('path').join(__dirname, 'fixtures', file), 'utf8');
    return text.split('\n').flatMap((line) => {
      const m = /^\.([\d.]+) = ([\w-]+): (.*)$/.exec(line);
      if (!m) return [];
      return [{ oid: m[1], value: m[2] === 'STRING' ? Buffer.from(JSON.parse(m[3]) as string) : Number(m[3]) }];
    });
  }
  const rows = walkRows('huawei-s-entity-walk.txt');

  it('reads CPU, memory and temperature from the main board', () => {
    expect(huaweiHealth(rows)).toEqual({
      cpuPct: 6, memPct: 56, memTotalKb: 235520, temperatures: [{ name: 'MPU Board 0', celsius: 31 }],
    });
  });

  it('fills in a status the standard MIBs left without them', () => {
    const s = gatewayStatus(rows as never, null, Date.now());
    expect(s).toMatchObject({ cpuPct: 6, memPct: 56, memTotalKb: 235520 });
    expect(s.temperatures).toEqual([{ name: 'MPU Board 0', celsius: 31 }]);
  });

  it('is empty for anything else', () => {
    expect(huaweiHealth([{ oid: '1.3.6.1.2.1.1.5.0', value: Buffer.from('x') }])).toEqual({ cpuPct: null, memPct: null, memTotalKb: null, temperatures: [] });
  });
});

describe('a Huawei switch\'s model (#607)', () => {
  it('comes from the first line of sysDescr when ENTITY-MIB has none', () => {
    const descr = 'S5735-L24T4X-A1 \r\nHuawei Versatile Routing Platform Software \r\n VRP (R) software,Version 5.170';
    expect(identify('1.3.6.1.4.1.2011.2.23.860', descr, { model: '' }).model).toBe('S5735-L24T4X-A1');
    expect(identify('1.3.6.1.4.1.2011.2.23.860', descr, { model: 'S5735-X' }).model).toBe('S5735-X');
    expect(identify('1.3.6.1.4.1.9.1.1', descr, {}).model).toBeNull();
  });
});
