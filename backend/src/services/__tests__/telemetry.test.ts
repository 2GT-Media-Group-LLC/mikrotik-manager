jest.mock('../../config/database');
jest.mock('../../utils/appVersion', () => ({ APP_VERSION: '1.2.0' }));

import { query } from '../../config/database';
import { setTelemetryEnabled, dismissTelemetryQuestion, sendTelemetryIfDue, telemetryView } from '../telemetry';

/** app_settings, in memory. */
let settings: Map<string, unknown>;
let sent: { url: string; body: Record<string, unknown> }[];
let reply: () => Promise<Response>;
const realFetch = global.fetch;

beforeEach(() => {
  settings = new Map();
  sent = [];
  reply = async () => new Response(null, { status: 204 });
  (query as jest.Mock).mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (/SELECT key, value FROM app_settings/.test(sql)) {
      const keys = params[0] as string[];
      return keys.filter((k) => settings.has(k)).map((k) => ({ key: k, value: settings.get(k) }));
    }
    if (/INSERT INTO app_settings/.test(sql)) { settings.set(params[0] as string, JSON.parse(params[1] as string)); return []; }
    if (/DELETE FROM app_settings WHERE key = 'telemetry_install_id'/.test(sql)) { settings.delete('telemetry_install_id'); return []; }
    if (/COUNT\(\*\) FROM devices/.test(sql)) return [{ devices: '42', sites: '3', clients: '512' }];
    return [];
  });
  global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return reply();
  }) as typeof fetch;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

const flush = () => new Promise((r) => setTimeout(r, 0));

it('is off by default, asks on a stable release, and sends nothing', async () => {
  const v = await telemetryView();
  expect(v.enabled).toBe(false);
  expect(v.ask).toBe(true);
  expect(v.preview).toEqual({ schema: 1, install_id: expect.stringMatching(/random id/), version: '1.2.0', devices: 42, sites: 3, clients: 512 });
  await sendTelemetryIfDue();
  expect(sent).toHaveLength(0);
});

it('turning it on makes an install id, answers the question, and sends the first report', async () => {
  await setTelemetryEnabled(true);
  await flush();
  const id = settings.get('telemetry_install_id') as string;
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(sent).toHaveLength(1);
  expect(sent[0].body).toEqual({ schema: 1, install_id: id, version: '1.2.0', devices: 42, sites: 3, clients: 512 });
  const v = await telemetryView();
  expect(v).toMatchObject({ enabled: true, ask: false, last_result: 'ok' });
  expect(v.preview.install_id).toBe(id);

  // Not again until the next day.
  await sendTelemetryIfDue();
  expect(sent).toHaveLength(1);
  await sendTelemetryIfDue(Date.now() + 26 * 3600_000);
  expect(sent).toHaveLength(2);
  expect(sent[1].body.install_id).toBe(id);
});

it('turning it off deletes the id and stops reports; on again is a new install', async () => {
  await setTelemetryEnabled(true);
  await flush();
  const first = settings.get('telemetry_install_id');
  await setTelemetryEnabled(false);
  expect(settings.has('telemetry_install_id')).toBe(false);
  await sendTelemetryIfDue(Date.now() + 30 * 3600_000);
  expect(sent).toHaveLength(1);
  expect((await telemetryView()).ask).toBe(false);

  await setTelemetryEnabled(true);
  await flush();
  expect(settings.get('telemetry_install_id')).not.toBe(first);
  expect(sent).toHaveLength(2);
});

it('"No thanks" holds for this stable line', async () => {
  await dismissTelemetryQuestion();
  expect((await telemetryView()).ask).toBe(false);
  expect(settings.get('telemetry_state')).toMatchObject({ asked_line: '1.2' });
  expect(settings.get('telemetry_enabled')).toBeUndefined();
});

it('a failed report is noted and not retried until the next day', async () => {
  reply = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
  await setTelemetryEnabled(true);
  await flush();
  expect((await telemetryView()).last_result).toBe('ENOTFOUND');
  await sendTelemetryIfDue();
  expect(sent).toHaveLength(1);
});

it('closing the question asks again on the next version; No thanks holds', async () => {
  await dismissTelemetryQuestion(true);
  expect(settings.get('telemetry_state')).toMatchObject({ later_version: '1.2.0' });
  expect((await telemetryView()).ask).toBe(false);
  await dismissTelemetryQuestion();
  expect(settings.get('telemetry_state')).toMatchObject({ asked_line: '1.2', answered_schema: 1 });
  expect(settings.get('telemetry_state')).not.toHaveProperty('later_version');
});
