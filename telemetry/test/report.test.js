import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { parseReport, storeReport, MAX_BODY } from '../src/report.js';
import { memoryD1 } from './d1.js';

const ID = '3b241101-e2bb-4255-8caf-4136c566a962';
const good = { schema: 1, install_id: ID, version: '1.2.0-beta.10', devices: 42, sites: 3, clients: 512 };

const post = (env, body, headers = {}) => worker.fetch(new Request('https://t.example/v1/report', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
}), env);

test('parseReport accepts a real report and keeps only known fields', () => {
  const r = parseReport({ ...good, hostname: 'router.example', ip: '10.0.0.1' });
  assert.deepEqual(r, { report: { install_id: ID, version: '1.2.0-beta.10', devices: 42, sites: 3, clients: 512 } });
  assert.deepEqual(parseReport({ ...good, version: '1.1.7' }).report.version, '1.1.7');
  assert.equal(parseReport({ ...good, install_id: ID.toUpperCase() }).report.install_id, ID);
});

test('parseReport refuses anything off', () => {
  const bad = [
    null, [], 'x', { ...good, schema: 2 }, { ...good, schema: undefined },
    { ...good, install_id: 'not-a-uuid' },
    { ...good, install_id: '3b241101-e2bb-1255-8caf-4136c566a962' }, // v1, not random
    { ...good, version: '1.2' }, { ...good, version: '1.2.0<script>' }, { ...good, version: 12 },
    { ...good, devices: -1 }, { ...good, devices: 1.5 }, { ...good, devices: '4' }, { ...good, sites: null },
    { ...good, clients: 10_000_001 }, { ...good, devices: 100_001 },
  ];
  for (const b of bad) assert.ok('error' in parseReport(b), JSON.stringify(b));
});

test('POST /v1/report stores the install and the day, and updates on the next check-in', async () => {
  const env = { DB: memoryD1() };
  const res = await post(env, good);
  assert.equal(res.status, 204);

  await storeReport(env.DB, { ...parseReport(good).report, devices: 50, version: '1.2.0-beta.11' }, new Date(Date.now() + 86_400_000));
  const row = env.DB.sqlite.prepare('SELECT * FROM installs').get();
  assert.equal(row.devices, 50);
  assert.equal(row.version, '1.2.0-beta.11');
  assert.equal(row.reports, 2);
  assert.ok(row.last_seen > row.first_seen);
  const days = env.DB.sqlite.prepare('SELECT day, devices FROM reports ORDER BY day').all();
  assert.equal(days.length, 2);
  assert.deepEqual(days.map((d) => d.devices), [42, 50]);
});

test('a second check-in the same day replaces that day\'s row', async () => {
  const env = { DB: memoryD1() };
  await post(env, good);
  await post(env, { ...good, clients: 600 });
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM reports').get().n, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT clients FROM reports').get().clients, 600);
  assert.equal(env.DB.sqlite.prepare('SELECT reports FROM installs').get().reports, 2);
});

test('bad requests are refused and store nothing', async () => {
  const env = { DB: memoryD1() };
  assert.equal((await post(env, '{not json')).status, 400);
  assert.equal((await post(env, { ...good, devices: -3 })).status, 400);
  assert.equal((await post(env, 'x'.repeat(MAX_BODY + 1))).status, 413);
  assert.equal((await post(env, good, { 'content-length': String(MAX_BODY + 10) })).status, 413);
  const get = await worker.fetch(new Request('https://t.example/v1/report'), env);
  assert.equal(get.status, 404);
  // No reason given: a refusal says nothing about what's expected.
  const bad = await post(env, { ...good, schema: 9 });
  assert.equal(bad.status, 400);
  assert.equal(await bad.text(), '');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM installs').get().n, 0);
});

test('nothing about the sender is stored', async () => {
  const env = { DB: memoryD1() };
  await post(env, good, { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9', 'user-agent': 'MikroTikManager/1.2.0' });
  const dump = JSON.stringify([
    env.DB.sqlite.prepare('SELECT * FROM installs').all(),
    env.DB.sqlite.prepare('SELECT * FROM reports').all(),
  ]);
  assert.ok(!dump.includes('203.0.113.9'));
  assert.ok(!dump.includes('MikroTikManager'));
});

test('the root and every other path are an empty 404', async () => {
  const env = { DB: memoryD1() };
  for (const [path, method] of [['/', 'GET'], ['/', 'POST'], ['/nope', 'GET'], ['/v1', 'GET'], ['/summary', 'POST']]) {
    const res = await worker.fetch(new Request(`https://t.example${path}`, { method }), env);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(await res.text(), '', `${method} ${path}`);
    assert.equal(res.headers.get('content-type'), null);
  }
});
