import { gatewayStatus, counter64, SYSTEM, IF_TABLE, IF_X_TABLE, UCD_CPU_IDLE, UCD_MEM, UCD_LOAD, HR_PROCESSOR_LOAD } from '../snmpGateway';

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
    expect(s.system).toEqual({ description: 'Linux 2GT-EFG 5.4', uptimeSec: 3600, contact: null, name: '2GT-EFG', location: 'Garage' });
    expect(s.interfaces).toHaveLength(1);
    expect(s.interfaces[0]).toMatchObject({ name: 'eth0', alias: 'WAN', up: true, disabled: false, speedMbps: 1000, inErrors: 2, inOctets: '1000', outOctets: '5000', rxBps: null });
    expect(s.cpuPct).toBe(7);
    expect(s.memPct).toBe(25);
    expect(s.load).toEqual([0.5, 0.4, 0.3]);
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
});
