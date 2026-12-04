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
 */
import { handleReport } from './report.js';
import { verifyAccess } from './access.js';
import { buildSummary, renderSummary, thresholdsFrom } from './summary.js';

const text = (status, body, extra = {}) => new Response(body, {
  status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...extra },
});

const ABOUT = `MikroTik Manager telemetry endpoint.

Installs that turn on Settings > General > Anonymous usage statistics send their
version and their device, site and client counts here once a day, with a random
install id. Nothing else, and no IP address is stored.
Source: https://github.com/2GT-Media-Group-LLC/mikrotik-manager/tree/dev/telemetry
`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/v1/report') {
      if (request.method !== 'POST') return text(405, 'Method not allowed', { allow: 'POST' });
      return handleReport(request, env);
    }

    if (pathname === '/summary' || pathname === '/summary.json') {
      if (request.method !== 'GET') return text(405, 'Method not allowed', { allow: 'GET' });
      // Closed unless Access let this request through: a 404, so the page's
      // existence isn't advertised either.
      if (!(await verifyAccess(request, env))) return text(404, 'Not found');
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

    if (pathname === '/' && request.method === 'GET') return text(200, ABOUT);
    return text(404, 'Not found');
  },
};
