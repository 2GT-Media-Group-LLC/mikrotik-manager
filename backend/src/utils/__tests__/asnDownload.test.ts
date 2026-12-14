import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { download } from '../asnDatabase';

describe('ASN database download', () => {
  let server: http.Server;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-'));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects, and removes the partial file, when the connection drops mid-body', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('abc');
      setTimeout(() => res.socket?.destroy(), 20);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    // The download goes to https.get; point it at the plain-http test server.
    jest.spyOn(https, 'get').mockImplementation(((_url: unknown, opts: unknown, cb: unknown) =>
      http.get(`http://127.0.0.1:${port}/`, opts as http.RequestOptions, cb as (res: http.IncomingMessage) => void)) as never);

    const dest = path.join(dir, 'asn.tsv.gz');
    const outcome = await Promise.race([
      download('https://example.test/asn.tsv.gz', dest).then(() => 'resolved', (e: Error) => `rejected: ${e.message}`),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 1500)),
    ]);

    expect(outcome).toMatch(/^rejected/);
    expect(fs.existsSync(`${dest}.part`)).toBe(false);
  });
});
