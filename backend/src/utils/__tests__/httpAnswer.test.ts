/** A server that stops half-way, against a real one on the loopback. */
jest.mock('../../config/database', () => ({ query: jest.fn().mockResolvedValue([]), queryOne: jest.fn() }));
import http from 'http';
import type { AddressInfo } from 'net';
import { alwaysSettles, ANSWER_CUT_OFF } from '../httpAnswer';
import { requestJson } from '../../services/dns/DnsLogService';

let answer: (res: http.ServerResponse) => void;
let server: http.Server;
let url: string;
beforeAll(async () => {
  server = http.createServer((_q, res) => answer(res));
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

const ask = () => requestJson(url, { tlsVerify: false, product: 'Test' });

describe('an answer cut off part-way', () => {
  it('fails instead of waiting for good', async () => {
    answer = (res) => { res.writeHead(200, { 'Content-Length': '1000' }); res.write('{"a":'); setTimeout(() => res.destroy(), 20); };
    await expect(ask()).rejects.toThrow(ANSWER_CUT_OFF);
    answer = (res) => { res.writeHead(200); res.write('{"a":'); setTimeout(() => res.destroy(), 20); }; // chunked
    await expect(ask()).rejects.toThrow(ANSWER_CUT_OFF);
  });

  it('still reads a whole one', async () => {
    answer = (res) => res.end('{"a":1}');
    expect(await ask()).toMatchObject({ status: 200, body: { a: 1 } });
    answer = (res) => { res.writeHead(204); res.end(); };
    expect(await ask()).toMatchObject({ status: 204, body: null });
  });

  it('gives up on one that trickles in for ever', async () => {
    let drip: NodeJS.Timeout | undefined;
    answer = (res) => { res.writeHead(200); drip = setInterval(() => res.write(' '), 10); };
    const wait = new Promise((resolve, reject) => {
      const req = http.get(url, (res) => { res.resume(); res.on('end', resolve); });
      alwaysSettles(req, reject, 200);
    });
    await expect(wait).rejects.toThrow(/No complete answer within/);
    clearInterval(drip);
  });
});
