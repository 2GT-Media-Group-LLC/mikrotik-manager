import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { buildSummary, renderSummary, compareVersionsDesc, thresholdsFrom } from '../src/summary.js';
import { resetCertCache } from '../src/access.js';
import { idsFrom, MAX_IDS } from '../src/remove.js';
import { memoryD1 } from './d1.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const DAY = 86_400_000;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** An install last seen `daysAgo`, first seen `firstDaysAgo`. */
function seed(db, n, { daysAgo, firstDaysAgo = daysAgo, version = '1.2.0-beta.10', devices = 10, sites = 1, clients = 100 }) {
  const last = new Date(NOW - daysAgo * DAY).toISOString();
  const first = new Date(NOW - firstDaysAgo * DAY).toISOString();
  db.sqlite.prepare(`INSERT INTO installs VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id(n), first, last, version, devices, sites, clients, 1);
  db.sqlite.prepare(`INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id(n), last.slice(0, 10), version, devices, sites, clients);
}

test('active, stale and gone by last check-in; totals over active only', async () => {
  const db = memoryD1();
  seed(db, 1, { daysAgo: 0, devices: 4, sites: 1, clients: 50, version: '1.1.7' });
  seed(db, 2, { daysAgo: 3, devices: 30, sites: 2, clients: 400 });
  seed(db, 3, { daysAgo: 10, devices: 250, sites: 12, clients: 9000, version: '1.2.0-beta.9' });
  seed(db, 4, { daysAgo: 45, devices: 1000 }); // stale
  seed(db, 5, { daysAgo: 200, devices: 1000 }); // gone

  const s = await buildSummary(db, { now: NOW });
  assert.deepEqual(s.installs, { total: 5, active: 3, stale: 1, gone: 1 });
  assert.deepEqual(s.active.devices, { total: 284, median: 30, max: 250 });
  assert.deepEqual(s.active.sites, { total: 15, median: 2, max: 12 });
  assert.equal(s.active.clients.total, 9450);
  assert.deepEqual(s.device_sizes.map((b) => [b.label, b.installs]),
    [['0–5', 1], ['6–20', 0], ['21–50', 1], ['51–200', 0], ['201+', 1]]);
  assert.deepEqual(s.versions.map((v) => v.version), ['1.2.0-beta.10', '1.2.0-beta.9', '1.1.7']);
  assert.deepEqual(s.recent.map((r) => r.status), ['active', 'active', 'active', 'stale', 'gone']);

  // Thresholds move the lines.
  const wide = await buildSummary(db, { now: NOW, activeDays: 60, goneDays: 365 });
  assert.deepEqual(wide.installs, { total: 5, active: 4, stale: 1, gone: 0 });
});

test('weekly installs and new installs, Monday-based weeks', async () => {
  const db = memoryD1();
  seed(db, 1, { daysAgo: 0, firstDaysAgo: 0 }); // Fri 2026-12-04, week of 11-30
  seed(db, 2, { daysAgo: 1, firstDaysAgo: 20 }); // Thu 12-03, first seen week of 11-09
  seed(db, 3, { daysAgo: 7, firstDaysAgo: 7 }); // Fri 11-27, week of 11-23
  const s = await buildSummary(db, { now: NOW });
  assert.deepEqual(s.weekly, [
    { week: '2026-11-23', installs: 1, new: 1 },
    { week: '2026-11-30', installs: 2, new: 1 },
  ]);
});

test('an empty database renders', async () => {
  const s = await buildSummary(memoryD1(), { now: NOW });
  assert.deepEqual(s.installs, { total: 0, active: 0, stale: 0, gone: 0 });
  assert.match(renderSummary(s), /No check-ins yet/);
});

test('the page escapes what it shows', async () => {
  const s = await buildSummary(memoryD1(), { now: NOW });
  s.versions = [{ version: '<img src=x>', installs: 1 }];
  const html = renderSummary(s);
  assert.ok(!html.includes('<img src=x>'));
  assert.ok(html.includes('&lt;img src=x&gt;'));
});

test('versions sort newest first, a release above its betas', () => {
  const v = ['1.2.0-beta.9', '1.1.7', '1.2.0', '1.2.0-beta.10', '1.10.0', '1.1.10'];
  assert.deepEqual(v.sort(compareVersionsDesc), ['1.10.0', '1.2.0', '1.2.0-beta.10', '1.2.0-beta.9', '1.1.10', '1.1.7']);
});

test('thresholds from the query string stay sane', () => {
  const t = (q) => thresholdsFrom(new URL(`https://t.example/summary${q}`));
  assert.deepEqual(t(''), { activeDays: 30, goneDays: 90 });
  assert.deepEqual(t('?active=7&gone=60'), { activeDays: 7, goneDays: 60 });
  assert.deepEqual(t('?active=120'), { activeDays: 120, goneDays: 120 });
  assert.deepEqual(t('?active=-1&gone=x'), { activeDays: 30, goneDays: 90 });
});

// --- Cloudflare Access ---------------------------------------------------------

const TEAM = 'example.cloudflareaccess.com';
const AUD = 'aud-tag-123';
let keys;
let realFetch;

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function token(claims, { kid = 'k1', key = keys.privateKey, alg = 'RS256' } = {}) {
  const h = b64url(JSON.stringify({ alg, kid, typ: 'JWT' }));
  const p = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}
const claims = (extra = {}) => ({ aud: [AUD], iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, ...extra });
const getSummary = (env, tok, path = '/summary') =>
  worker.fetch(new Request(`https://t.example${path}`, { headers: tok ? { 'cf-access-jwt-assertion': tok } : {} }), env);

beforeEach(async () => {
  resetCertCache();
  keys = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
    return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'content-type': 'application/json' } });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

test('the summary needs a valid Access token', async () => {
  const env = { DB: memoryD1(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
  const ok = await getSummary(env, await token(claims()));
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /MikroTik Manager telemetry/);
  const js = await getSummary(env, await token(claims()), '/summary.json');
  assert.equal(js.status, 200);
  assert.equal((await js.json()).installs.total, 0);

  const other = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  const refused = [
    undefined,
    'garbage',
    await token(claims({ aud: ['someone-else'] })),
    await token(claims({ iss: 'https://evil.cloudflareaccess.com' })),
    await token(claims({ exp: Math.floor(Date.now() / 1000) - 5 })),
    await token(claims({ exp: undefined })),
    await token(claims(), { kid: 'unknown' }),
    await token(claims(), { key: other.privateKey }),
    await token(claims(), { alg: 'none' }),
  ];
  for (const t of refused) assert.equal((await getSummary(env, t)).status, 404, String(t).slice(0, 40));
});

test('without Access configured the summary stays closed', async () => {
  const tok = await token(claims());
  for (const env of [
    { DB: memoryD1() },
    { DB: memoryD1(), ACCESS_TEAM_DOMAIN: TEAM },
    { DB: memoryD1(), ACCESS_AUD: AUD },
    { DB: memoryD1(), ACCESS_TEAM_DOMAIN: 'attacker.example.com', ACCESS_AUD: AUD },
  ]) assert.equal((await getSummary(env, tok)).status, 404);
});

// --- Removing installs by hand -------------------------------------------------

const ORIGIN = 'https://t.example';
const accessEnv = () => ({ DB: memoryD1(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD });
const count = (db, table) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const confirmPage = async (env, ids, tok) => worker.fetch(new Request(
  `${ORIGIN}/summary/remove?${ids.map((i) => `id=${encodeURIComponent(i)}`).join('&')}`,
  { headers: tok ? { 'cf-access-jwt-assertion': tok } : {} }), env);
const removePost = async (env, ids, { tok, origin = ORIGIN } = {}) => worker.fetch(new Request(`${ORIGIN}/summary/remove`, {
  method: 'POST',
  headers: {
    'content-type': 'application/x-www-form-urlencoded',
    ...(tok ? { 'cf-access-jwt-assertion': tok } : {}),
    ...(origin ? { origin } : {}),
  },
  body: new URLSearchParams(ids.map((i) => ['id', i])).toString(),
}), env);

test('the summary lists each install with a checkbox that leads to the confirm page', async () => {
  const env = accessEnv();
  seed(env.DB, 1, { daysAgo: 0 });
  const html = await (await getSummary(env, await token(claims()))).text();
  assert.match(html, /<form method="get" action="\/summary\/remove">/);
  assert.match(html, new RegExp(`name="id" value="${id(1)}"`));
  assert.match(html, /Remove selected/);
});

test('the confirm page lists only real, selected installs and deletes nothing', async () => {
  const env = accessEnv();
  seed(env.DB, 1, { daysAgo: 0 });
  seed(env.DB, 2, { daysAgo: 400, version: '1.1.7' });
  const tok = await token(claims());
  const res = await confirmPage(env, [id(2), id(2).toUpperCase(), 'not-an-id', id(9)], tok);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /form-action 'self'/);
  const html = await res.text();
  assert.match(html, /Remove 1 install\?/);
  assert.match(html, new RegExp(`type="hidden" name="id" value="${id(2)}"`));
  assert.ok(!html.includes(id(1)));
  assert.equal(count(env.DB, 'installs'), 2);

  // Nothing selected: back to the summary.
  const none = await confirmPage(env, [], tok);
  assert.equal(none.status, 303);
  assert.equal(none.headers.get('location'), '/summary');
  // Gone since: says so.
  assert.match(await (await confirmPage(env, [id(9)], tok)).text(), /Nothing to remove/);
});

test('removing deletes the installs and their daily rows, and leaves the rest', async () => {
  const env = accessEnv();
  seed(env.DB, 1, { daysAgo: 0 });
  seed(env.DB, 2, { daysAgo: 2 });
  seed(env.DB, 3, { daysAgo: 400 });
  const res = await removePost(env, [id(2), id(3)], { tok: await token(claims()) });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/summary');
  assert.deepEqual(env.DB.sqlite.prepare('SELECT install_id FROM installs').all().map((r) => r.install_id), [id(1)]);
  assert.deepEqual(env.DB.sqlite.prepare('SELECT install_id FROM reports').all().map((r) => r.install_id), [id(1)]);
  const s = await buildSummary(env.DB, { now: NOW });
  assert.equal(s.installs.total, 1);
});

test('removing needs Access and this site\'s own page', async () => {
  const env = accessEnv();
  seed(env.DB, 1, { daysAgo: 0 });
  const tok = await token(claims());
  assert.equal((await removePost(env, [id(1)])).status, 404);
  assert.equal((await removePost(env, [id(1)], { tok: await token(claims({ aud: ['someone-else'] })) })).status, 404);
  assert.equal((await removePost(env, [id(1)], { tok, origin: 'https://evil.example' })).status, 404);
  assert.equal((await removePost(env, [id(1)], { tok, origin: null })).status, 404);
  assert.equal((await confirmPage(env, [id(1)])).status, 404);
  const big = await worker.fetch(new Request(`${ORIGIN}/summary/remove`, {
    method: 'POST', headers: { 'cf-access-jwt-assertion': tok, origin: ORIGIN }, body: 'id=' + 'x'.repeat(20_000),
  }), env);
  assert.equal(big.status, 404);
  for (const method of ['PUT', 'DELETE']) {
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/summary/remove`, { method, headers: { 'cf-access-jwt-assertion': tok, origin: ORIGIN } }), env)).status, 404);
  }
  assert.equal(count(env.DB, 'installs'), 1);
  assert.equal(count(env.DB, 'reports'), 1);
});

test('idsFrom keeps valid v4 ids once each, and refuses none or too many', () => {
  assert.deepEqual(idsFrom([id(1), ` ${id(1).toUpperCase()} `, 'x', id(2)]), [id(1), id(2)]);
  assert.equal(idsFrom([]), null);
  assert.equal(idsFrom(['nope']), null);
  assert.equal(idsFrom(Array.from({ length: MAX_IDS + 1 }, (_, i) => id(i + 1))), null);
  assert.equal(idsFrom(Array.from({ length: MAX_IDS }, (_, i) => id(i + 1))).length, MAX_IDS);
});
