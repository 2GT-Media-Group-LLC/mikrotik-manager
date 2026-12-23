import http from 'http';
import type { AddressInfo } from 'net';
import https from 'https';

jest.mock('../../../config/database', () => ({ query: jest.fn(async () => []), queryOne: jest.fn() }));
jest.mock('../../../utils/sealed', () => ({ unseal: (v: string) => v.replace(/^enc:/, '') }));

import { query } from '../../../config/database';
import { clientMatcher, fromNextdns, matchNote, type NextdnsEntry } from '../nextdnsLog';
import { summarise } from '../adguardLog';
import { readNextdns, testNextdns, nextdnsWaitsUntil, clearNextdnsWait } from '../nextdns';

const site = { public: ['203.0.113.5', '2001:db8:10::/48'], routers6: ['2001:db8:10::1'] };
const at = (over: Partial<NextdnsEntry>): NextdnsEntry => ({
  timestamp: '2026-11-30T10:15:24.068Z', domain: 'www.example.com', status: 'default', type: 'A', clientIp: '203.0.113.5', ...over,
});

describe('NextDNS log entries (#710)', () => {
  const match = clientMatcher(site);

  it('ties a lookup to the local address a device reports, at this site only', () => {
    const device = { id: 'A1B2C', name: 'Laptop', localIp: '192.168.88.20' };
    expect(match(at({ device }))).toBe('192.168.88.20');
    // The same laptop elsewhere: 192.168.88.20 is somebody else here.
    expect(match(at({ device, clientIp: '198.51.100.9' }))).toBeNull();
    // Nothing says where it was.
    expect(match(at({ device, clientIp: undefined }))).toBeNull();
    expect(match(at({ device: { ...device, localIp: '127.0.0.1' } }))).toBeNull();
  });

  it('never takes the shared public address, or a device name, for a client', () => {
    expect(match(at({}))).toBeNull();
    expect(match(at({ device: { id: 'A1B2C', name: 'Laptop' } }))).toBeNull();
  });

  it('takes an IPv6 address of the site as the client, but not a router’s', () => {
    expect(match(at({ clientIp: '2001:db8:10:1::50' }))).toBe('2001:db8:10:1::50');
    expect(match(at({ clientIp: '2001:db8:10::1' }))).toBeNull();
    expect(match(at({ clientIp: '2001:db8:99::50' }))).toBeNull();
  });

  it('keeps what no client could be tied to in the totals', () => {
    const { counts, used } = summarise(fromNextdns([
      at({ device: { id: 'x', localIp: '192.168.88.20' } }), at({ status: 'blocked' }), at({ status: 'allowed' }), at({ domain: undefined }),
    ], site), null);
    expect(used).toBe(3);
    expect(counts.find((c) => c.clientIp === '192.168.88.20')).toMatchObject({ allowed: 1, blocked: 0 });
    expect(counts.find((c) => c.clientIp === '')).toMatchObject({ allowed: 1, blocked: 1 });
  });

  it('says why nothing could be tied to a client', () => {
    expect(matchNote([], site)).toBeNull();
    expect(matchNote([at({ device: { localIp: '192.168.88.20' } })], site)).toBeNull();
    expect(matchNote([at({ domain: undefined })], site)).toMatch(/domain names/);
    expect(matchNote([at({ clientIp: undefined })], site)).toMatch(/client IPs/);
    expect(matchNote([at({})], { public: [], routers6: [] })).toMatch(/public address/);
    expect(matchNote([at({ clientIp: '198.51.100.9' })], site)).toMatch(/None of the latest/);
    expect(matchNote([at({})], site)).toMatch(/which device/);
  });
});

/**
 * A stand-in for api.nextdns.io, built from its documentation: the real
 * request is made, then sent to this server instead.
 */
describe('reading NextDNS (#710)', () => {
  let server: http.Server;
  let requests: { host: string; path: string; key: unknown; verified: unknown }[] = [];
  let answer: (url: URL) => { status?: number; headers?: Record<string, string>; body: unknown };
  let spy: jest.SpyInstance;

  beforeAll((done) => {
    server = http.createServer((req, res) => {
      const a = answer(new URL(req.url!, 'http://x'));
      res.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...a.headers }).end(JSON.stringify(a.body));
    }).listen(0, '127.0.0.1', done);
  });
  afterAll((done) => { server.close(done); });
  beforeEach(() => {
    requests = [];
    clearNextdnsWait(7);
    (query as jest.Mock).mockReset().mockResolvedValue([]);
    spy = jest.spyOn(https, 'request').mockImplementation(((u: URL, opts: https.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
      requests.push({ host: u.host, path: u.pathname + u.search, key: (opts.headers as Record<string, string>)['X-Api-Key'], verified: opts.rejectUnauthorized });
      return http.request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: u.pathname + u.search, method: opts.method, headers: opts.headers }, cb);
    }) as never);
  });
  afterEach(() => spy.mockRestore());

  const src = { id: 7, site_id: 1, username: 'abc123', password: 'enc:the-key', public_addresses: '203.0.113.5' };
  const refused = { status: 403, body: { errors: [{ code: 'authRequired' }] } };

  it('follows the pages, oldest first, with the key only to api.nextdns.io', async () => {
    answer = (u) => (u.searchParams.get('cursor')
      ? { body: { data: [at({ domain: 'second.example' })], meta: { pagination: { cursor: null } } } }
      : { body: { data: [at({ device: { localIp: '192.168.88.20' } })], meta: { pagination: { cursor: 'next-1' } } } });
    const r = await readNextdns(src, Date.now() - 600_000);
    expect(r.items.map((i) => [i.question?.name, i.client ?? null])).toEqual([['www.example.com', '192.168.88.20'], ['second.example', null]]);
    expect(r.note).toBeNull();
    expect(requests).toHaveLength(2);
    for (const q of requests) expect(q).toMatchObject({ host: 'api.nextdns.io', key: 'the-key', verified: true });
    const q = new URL(requests[0].path, 'http://x');
    expect(q.pathname).toBe('/profiles/abc123/logs');
    expect(Object.fromEntries(q.searchParams)).toMatchObject({ raw: '1', sort: 'asc', limit: '1000', from: expect.any(String), to: expect.any(String) });
  });

  it('stops when the cursor repeats, and goes back a day at most', async () => {
    answer = () => ({ body: { data: [at({})], meta: { pagination: { cursor: 'same' } } } });
    await readNextdns(src, 0);
    expect(requests).toHaveLength(2);
    expect(Date.parse(new URL(requests[0].path, 'http://x').searchParams.get('from')!)).toBeGreaterThan(Date.now() - 25 * 3_600_000);
  });

  it('knows the public addresses the site’s routers hold', async () => {
    (query as jest.Mock).mockImplementation(async (sql: string) => (sql.includes('ip_addresses_jsonb')
      ? [{ v4: [{ address: '192.168.88.1/24' }, { address: '198.51.100.7/24' }], v6: [{ address: '2001:db8:10:1::1/64' }] }] : []));
    answer = () => ({ body: { data: [
      at({ clientIp: '198.51.100.7', device: { localIp: '192.168.88.21' } }),
      at({ clientIp: '198.51.100.8', device: { localIp: '192.168.88.22' } }),
      at({ clientIp: '2001:db8:10:1::50' }),
    ], meta: {} } });
    const r = await readNextdns({ ...src, public_addresses: '' }, Date.now() - 600_000);
    expect(r.items.map((i) => i.client ?? null)).toEqual(['192.168.88.21', null, '2001:db8:10:1::50']);
  });

  it('waits after a 429, longer each time, and asks nothing meanwhile', async () => {
    answer = () => ({ status: 429, body: { errors: [{ code: 'rateLimit' }] } });
    await expect(readNextdns(src, Date.now() - 600_000)).rejects.toThrow(/limiting requests/);
    const first = nextdnsWaitsUntil(7)! - Date.now();
    expect(first).toBeGreaterThan(100_000);
    await expect(readNextdns(src, Date.now() - 600_000)).rejects.toThrow(/read again in 2 minutes/);
    expect(requests).toHaveLength(1);
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 200_000);
    await expect(readNextdns(src, Date.now() - 600_000)).rejects.toThrow(/limiting/);
    expect(nextdnsWaitsUntil(7)! - Date.now()).toBeGreaterThan(first + 60_000);
    now.mockRestore();
  });

  it('takes the wait NextDNS asks for, and keeps the pages it got before', async () => {
    answer = (u) => (u.searchParams.get('cursor') ? { status: 429, headers: { 'retry-after': '900' }, body: { errors: [{ code: 'rateLimit' }] } }
      : { body: { data: [at({})], meta: { pagination: { cursor: 'n' } } } });
    expect((await readNextdns(src, Date.now() - 600_000)).items).toHaveLength(1);
    expect(nextdnsWaitsUntil(7)! - Date.now()).toBeGreaterThan(890_000);
  });

  it('never puts the key in an error', async () => {
    answer = () => refused;
    const e = await readNextdns(src, Date.now() - 600_000).catch((x) => x as Error);
    expect((e as Error).message).toBe('NextDNS refused the API key');
  });

  it('tests a key and profile, and what the profile’s log leaves out', async () => {
    const drop = { ip: false, domain: false };
    let settings: unknown = { enabled: true, drop };
    answer = (u) => (u.pathname.endsWith('/settings/logs') ? { body: { data: settings } } : { body: { data: [at({}), at({})], meta: {} } });
    expect(await testNextdns(src)).toEqual({ entries: 2, notes: [] });
    expect(new URL(requests[1].path, 'http://x').searchParams.get('limit')).toBe('10');
    settings = { enabled: true, drop: { ...drop, ip: true } };
    expect((await testNextdns(src)).notes).toHaveLength(1);
    settings = { enabled: true, drop: { ...drop, domain: true } };
    await expect(testNextdns(src)).rejects.toThrow(/domain names/);
    settings = { enabled: false, drop };
    await expect(testNextdns(src)).rejects.toThrow(/keeps no logs/);
  });

  it('names the profiles a key does have', async () => {
    answer = (u) => (u.pathname === '/profiles' ? { body: { data: [{ id: 'c2ke6y', name: 'Home' }, { id: 'zz9', name: null }] } }
      : { status: 404, body: { errors: [{ code: 'notFound' }] } });
    await expect(testNextdns(src)).rejects.toThrow('This API key has no profile abc123. Its profiles: Home (c2ke6y), zz9.');
    answer = () => refused;
    await expect(testNextdns(src)).rejects.toThrow(/refused the API key/);
  });
});
