/**
 * MikroTik Manager's anonymous usage endpoint (opt-in, off by default in the
 * app). Runs as a Cloudflare Worker with a D1 database.
 *
 *   POST /v1/report     an install's daily check-in (open)
 *   GET  /summary       what the check-ins add up to (private: Cloudflare Access)
 *   GET  /summary.json  the same, as JSON
 *   GET/POST /summary/remove  remove test installs by hand (private, remove.js)
 *
 * No IP address is read or stored: the Worker never looks at the sender's
 * address, and Workers Logs stays off in wrangler.toml.
 *
 * Anything else, the root included, is an empty 404, and a refused report an
 * empty 400: nothing tells a passer-by what this is or what it expects.
 */
import { handleReport } from './report.js';
import { verifyAccess } from './access.js';
import { buildSummary, renderSummary, thresholdsFrom } from './summary.js';
import { idsFrom, findInstalls, removeInstalls, renderConfirm, sameOrigin } from './remove.js';

/** Everything that isn't a real request gets an empty 404: nothing about what this is. */
const notFound = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });

/** The private pages: no scripts, forms only back to this site. */
const html = (body) => new Response(body, {
  headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    'x-robots-tag': 'noindex',
  },
});
const backToSummary = () => new Response(null, { status: 303, headers: { location: '/summary', 'cache-control': 'no-store' } });

/** Largest remove form accepted: 200 ids are about 9 KB. */
const MAX_FORM = 16_384;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/v1/report') {
      if (request.method !== 'POST') return notFound();
      return handleReport(request, env);
    }

    if (pathname === '/summary' || pathname === '/summary.json') {
      if (request.method !== 'GET') return notFound();
      // Closed unless Access let this request through: a 404, so the page's
      // existence isn't advertised either.
      if (!(await verifyAccess(request, env))) return notFound();
      const summary = await buildSummary(env.DB, thresholdsFrom(url));
      if (pathname === '/summary.json') {
        return new Response(JSON.stringify(summary, null, 2), {
          headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        });
      }
      return html(renderSummary(summary));
    }

    if (pathname === '/summary/remove') {
      if (request.method !== 'GET' && request.method !== 'POST') return notFound();
      if (!(await verifyAccess(request, env))) return notFound();
      if (request.method === 'GET') {
        const ids = idsFrom(url.searchParams.getAll('id'));
        if (!ids) return backToSummary();
        return html(renderConfirm(await findInstalls(env.DB, ids)));
      }
      if (!sameOrigin(request)) return notFound();
      if (Number(request.headers.get('content-length')) > MAX_FORM) return notFound();
      const text = await request.text();
      if (text.length > MAX_FORM) return notFound();
      const ids = idsFrom(new URLSearchParams(text).getAll('id'));
      if (ids) await removeInstalls(env.DB, ids);
      return backToSummary();
    }

    return notFound();
  },
};
