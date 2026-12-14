/**
 * Removing installs by hand, for test installs that will never check in again.
 *
 *   GET  /summary/remove?id=…&id=…   a confirm page listing what goes
 *   POST /summary/remove             deletes them, then back to /summary
 *
 * Both sit behind Cloudflare Access like the summary (index.js checks the
 * token). The POST also has to come from this site's own page: a form on
 * another site can't send it, whatever the Access cookie does.
 *
 * Removing deletes the install and its daily rows, so it drops out of every
 * count and the weekly chart. An install that does check in again just comes
 * back as a new one.
 */
import { PAGE_STYLE, esc } from './summary.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The summary lists at most 200, so nobody selects more. */
export const MAX_IDS = 200;

/** The install ids asked for: valid ones only, each once. Null if there are none or too many. */
export function idsFrom(values) {
  const ids = [...new Set(values.map((v) => String(v).trim().toLowerCase()))].filter((v) => UUID_V4.test(v));
  return ids.length && ids.length <= MAX_IDS ? ids : null;
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `?${i + 1}`).join(', ');

export async function findInstalls(db, ids) {
  const { results } = await db.prepare(
    `SELECT install_id, first_seen, last_seen, version, devices, sites, clients, reports
       FROM installs WHERE install_id IN (${placeholders(ids.length)}) ORDER BY last_seen DESC`,
  ).bind(...ids).all();
  return results;
}

export async function removeInstalls(db, ids) {
  const where = `install_id IN (${placeholders(ids.length)})`;
  await db.batch([
    db.prepare(`DELETE FROM reports WHERE ${where}`).bind(...ids),
    db.prepare(`DELETE FROM installs WHERE ${where}`).bind(...ids),
  ]);
}

/** True when a POST came from a page on this same site. */
export function sameOrigin(request) {
  return request.headers.get('origin') === new URL(request.url).origin;
}

export function renderConfirm(rows) {
  const n = rows.length;
  const what = n === 1 ? '1 install' : `${n} installs`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Remove installs · MTM Telemetry</title>
${PAGE_STYLE}</head>
<body><main>
  <h1>${n ? `Remove ${esc(what)}?` : 'Nothing to remove'}</h1>
  ${n ? `<p class="sub">This deletes ${n === 1 ? 'it' : 'them'} and every daily check-in, so ${n === 1 ? 'it drops' : 'they drop'} out of the counts and the weekly chart.
    It can't be undone. If one checks in again later, it comes back as a new install.</p>
  <form method="post" action="/summary/remove">
  <div class="card"><table>
    <thead><tr><th>Install</th><th>Last check-in</th><th>First seen</th><th>Version</th>
      <th class="n">Devices</th><th class="n">Sites</th><th class="n">Clients</th><th class="n">Reports</th></tr></thead><tbody>
    ${rows.map((r) => `<tr>
      <td class="mono">${esc(r.install_id)}<input type="hidden" name="id" value="${esc(r.install_id)}"></td>
      <td>${esc(r.last_seen.slice(0, 16).replace('T', ' '))}</td><td>${esc(r.first_seen.slice(0, 10))}</td><td>${esc(r.version)}</td>
      <td class="n">${esc(r.devices)}</td><td class="n">${esc(r.sites)}</td><td class="n">${esc(r.clients)}</td><td class="n">${esc(r.reports)}</td>
    </tr>`).join('')}
  </tbody></table></div>
  <div class="actions"><button type="submit" class="danger">Remove ${esc(what)}</button><a class="button" href="/summary">Cancel</a></div>
  </form>`
    : `<p class="sub">None of the selected installs are there any more.</p>
  <div class="actions"><a class="button" href="/summary">Back</a></div>`}
</main></body></html>`;
}
