/**
 * MikroTik Manager's anonymous usage endpoint (opt-in, off by default in the
 * app). Runs as a Cloudflare Worker with a D1 database.
 *
 *   POST /v1/report     an install's daily check-in (open)
 *   GET  /summary       what the check-ins add up to (private: Cloudflare Access)
 *   GET  /summary.json  the same, as JSON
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

/** Everything that isn't a real request gets an empty 404: nothing about what this is. */
const notFound = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });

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
      return new Response(renderSummary(summary), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          'x-robots-tag': 'noindex',
        },
      });
    }

    return notFound();
  },
};
