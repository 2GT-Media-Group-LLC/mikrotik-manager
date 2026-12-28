/**
 * Agents that can't answer GETBULK (#737, a D-Link DGS-1100): a made-up agent
 * on UDP that ignores bulk requests, or ones for more than so many rows.
 */
import * as snmp from 'net-snmp';
import { SnmpReader, forgetPaces } from '../snmpReader';

// Quick timeouts for the sessions clientIpSources opens, too.
jest.mock('net-snmp', () => {
  const real = jest.requireActual('net-snmp');
  return { ...real, createSession: (a: string, c: string, o: object) => real.createSession(a, c, { ...o, timeout: 150, retries: 0 }) };
});
jest.mock('../../config/database', () => ({ query: jest.fn(async () => []), queryOne: jest.fn(async () => null) }));
jest.mock('../../config/influxdb', () => ({ getWriteApi: () => ({ writePoint: () => undefined }) }));
jest.mock('../AlertService', () => ({ alertService: { dispatch: jest.fn() } }));

const TABLE = '1.3.6.1.2.1.2.2.1.10';
const ROWS = 25;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** `bulk`: the most rows it answers a GETBULK for; 0 for none at all. `hangs`: under this OID it answers nothing. */
function agentWith(bulk: number, hangs?: string): Promise<{ port: number; asked: Record<string, number>; mute: () => void; close: () => void }> {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const asked: Record<string, number> = { get: 0, next: 0, bulk: 0 };
  let silent = false;
  const agent: any = (snmp as any).createAgent({ port, address: '127.0.0.1', disableAuthorization: true, accessControlModelType: 0 }, () => undefined);
  const mib = agent.getMib();
  const scalar = (name: string, oid: string, type: number, value: unknown) => {
    agent.registerProvider({ name, type: (snmp as any).MibProviderType.Scalar, oid, scalarType: type, maxAccess: 2 });
    mib.setScalarValue(name, value);
  };
  scalar('sysDescr', '1.3.6.1.2.1.1.1', 4, 'DGS-1100-08 Gigabit Ethernet Switch');
  scalar('sysObjectID', '1.3.6.1.2.1.1.2', 6, '1.3.6.1.4.1.171.10.134.2.1');
  scalar('sysName', '1.3.6.1.2.1.1.5', 4, 'lab');
  for (let i = 1; i <= ROWS; i++) scalar(`in${i}`, `${TABLE}.${i}`, 65, i * 100);
  const wrap = (fn: string, count: string, refuse: (m: any) => boolean) => {
    const was = agent[fn].bind(agent);
    agent[fn] = (socket: unknown, m: any, rinfo: unknown) => {
      asked[count]++;
      if (silent || refuse(m)) return;
      was(socket, m, rinfo);
    };
  };
  const stuck = (m: any) => !!hangs && m.pdu.varbinds.some((v: any) => v.oid === hangs || v.oid.startsWith(`${hangs}.`));
  wrap('getRequest', 'get', () => false);
  wrap('getNextRequest', 'next', stuck);
  wrap('getBulkRequest', 'bulk', (m) => m.pdu.maxRepetitions > bulk || stuck(m));
  return new Promise((resolve) => setTimeout(() => resolve({ port, asked, mute: () => { silent = true; }, close: () => agent.close() }), 100));
}

const reader = (port: number) => new SnmpReader(
  snmp.createSession('127.0.0.1', 'public', { port, retries: 0, timeout: 150, version: snmp.Version2c } as never), `127.0.0.1:${port}`);
const table = async (port: number, oid = TABLE) => {
  const r = reader(port); const rows: { oid: string; value: Buffer }[] = [];
  try { await r.walk(oid, rows, Date.now() + 10_000, 1000); } finally { r.close(); }
  return rows;
};

describe('SNMP agents and bulk requests (#737)', () => {
  let a: Awaited<ReturnType<typeof agentWith>>;
  beforeEach(() => forgetPaces());
  afterEach(() => a.close());

  it('reads an ordinary agent in bulk only', async () => {
    a = await agentWith(50);
    const rows = await table(a.port);
    expect(rows.map((r) => Number(r.value))).toEqual(Array.from({ length: ROWS }, (_, i) => (i + 1) * 100));
    expect(a.asked).toEqual({ get: 0, next: 0, bulk: 1 });
  });

  it('reads one that never answers a bulk request a row at a time, and remembers', async () => {
    a = await agentWith(0);
    expect(await table(a.port)).toHaveLength(ROWS);
    const bulks = a.asked.bulk;
    expect(bulks).toBe(2); // 50 rows, then 10
    expect(await table(a.port)).toHaveLength(ROWS);
    expect(a.asked.bulk).toBe(bulks);
  });

  it('asks for fewer rows where that’s enough', async () => {
    a = await agentWith(10);
    expect(await table(a.port)).toHaveLength(ROWS);
    expect(a.asked.next).toBe(1);
  });

  it('stops asking a device that doesn’t answer at all', async () => {
    a = await agentWith(50);
    a.mute();
    const r = reader(a.port);
    for (let i = 0; i < 6; i++) await expect(r.walk(`${TABLE}.${i}`, [], Date.now() + 10_000, 1000)).rejects.toThrow(/timed out/i);
    r.close();
    expect(a.asked).toEqual({ get: 1, next: 2, bulk: 1 });
  });

  it('still reads the other tables of one that hangs on some', async () => {
    a = await agentWith(50, '1.3.6.1.2.1.4');
    const r = reader(a.port); const rows: { oid: string; value: Buffer }[] = [];
    for (const oid of ['1.3.6.1.2.1.4.22', '1.3.6.1.2.1.4.35']) await expect(r.walk(oid, rows, Date.now() + 10_000, 1000)).rejects.toThrow(/timed out/i);
    await r.walk(TABLE, rows, Date.now() + 10_000, 1000);
    r.close();
    expect(rows).toHaveLength(ROWS);
  });

  it('saves a walk of one that never answers a bulk request', async () => {
    a = await agentWith(0);
    const { readWalk } = await import('../clientIpSources');
    const { rows, complete } = await readWalk({ address: '127.0.0.1', port: a.port, version: 'v2c', community: 'public' });
    expect(complete).toBe(true);
    expect(rows.filter((r) => r.oid.startsWith(TABLE))).toHaveLength(ROWS);
  });

  it('reads a switch that answers but gives no ARP table, and not a silent one', async () => {
    a = await agentWith(50, '1.3.6.1.2.1.4');
    const { runSource } = await import('../clientIpSources');
    const { encrypt } = await import('../../utils/crypto');
    const source = (role: string) => ({ id: 1, site_id: 1, name: 'lab', role, address: '127.0.0.1', port: a.port, version: 'v2c', community_encrypted: encrypt('public'), enabled: true }) as never;
    expect(await runSource(source('switch'))).toEqual({ found: 0, filled: 0 });
    // A gateway is there for its ARP table.
    expect((await runSource(source('gateway'))).error).toMatch(/no answer/);
    a.mute();
    expect((await runSource(source('switch'))).error).toMatch(/no answer/);
  }, 30_000);
});
