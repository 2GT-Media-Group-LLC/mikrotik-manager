/**
 * POST /v1/report: one install's check-in.
 *
 * Only the fields below are read; anything else in the body is ignored and
 * never stored. The sender's IP address is never read or stored.
 */

/** Largest body accepted. A real report is about 150 bytes. */
export const MAX_BODY = 2048;

/** Upper bounds that no real install comes near; anything above is refused. */
export const LIMITS = { devices: 100_000, sites: 10_000, clients: 10_000_000 };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** 1.2.0, 1.2.0-beta.10 */
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,4}(-(alpha|beta|rc)\.\d{1,4})?$/;

/**
 * Check a parsed body.
 * @returns {{ report: { install_id: string, version: string, devices: number, sites: number, clients: number } } | { error: string }}
 */
export function parseReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'body must be a JSON object' };
  if (body.schema !== 1) return { error: 'unknown schema' };
  const id = typeof body.install_id === 'string' ? body.install_id.toLowerCase() : '';
  if (!UUID_V4.test(id)) return { error: 'install_id must be a random (v4) UUID' };
  if (typeof body.version !== 'string' || !VERSION.test(body.version)) return { error: 'bad version' };
  const report = { install_id: id, version: body.version };
  for (const [key, max] of Object.entries(LIMITS)) {
    const v = body[key];
    if (!Number.isSafeInteger(v) || v < 0 || v > max) return { error: `${key} must be a whole number from 0 to ${max}` };
    report[key] = v;
  }
  return { report };
}

/** Save a check-in: the install's current state, and the day's row. */
export async function storeReport(db, r, now = new Date()) {
  const ts = now.toISOString();
  const day = ts.slice(0, 10);
  await db.batch([
    db.prepare(
      `INSERT INTO installs (install_id, first_seen, last_seen, version, devices, sites, clients, reports)
       VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, 1)
       ON CONFLICT (install_id) DO UPDATE SET
         last_seen = excluded.last_seen, version = excluded.version, devices = excluded.devices,
         sites = excluded.sites, clients = excluded.clients, reports = installs.reports + 1`,
    ).bind(r.install_id, ts, r.version, r.devices, r.sites, r.clients),
    db.prepare(
      `INSERT INTO reports (install_id, day, version, devices, sites, clients)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (install_id, day) DO UPDATE SET
         version = excluded.version, devices = excluded.devices, sites = excluded.sites, clients = excluded.clients`,
    ).bind(r.install_id, day, r.version, r.devices, r.sites, r.clients),
  ]);
}

const json = (status, obj) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export async function handleReport(request, env) {
  const declared = Number(request.headers.get('content-length'));
  if (declared > MAX_BODY) return json(413, { error: 'too large' });
  const text = await request.text();
  if (text.length > MAX_BODY) return json(413, { error: 'too large' });
  let body;
  try { body = JSON.parse(text); } catch { return json(400, { error: 'body must be JSON' }); }
  const parsed = parseReport(body);
  if ('error' in parsed) return json(400, { error: parsed.error });
  await storeReport(env.DB, parsed.report);
  return new Response(null, { status: 204 });
}
