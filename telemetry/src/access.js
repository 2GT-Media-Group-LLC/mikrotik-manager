/**
 * The summary is private: Cloudflare Access signs people in in front of it.
 * The Worker checks Access's signed token as well, so a missing or misconfigured
 * Access rule leaves the summary closed (404), not open.
 *
 * Needs ACCESS_TEAM_DOMAIN (e.g. "2guystek.cloudflareaccess.com") and
 * ACCESS_AUD (the Access application's audience tag). Without both, the
 * summary is never shown.
 */

const TEAM = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
const CERTS_TTL_MS = 60 * 60 * 1000;
let certCache = { team: '', at: 0, keys: [] };

/** For tests. */
export function resetCertCache() { certCache = { team: '', at: 0, keys: [] }; }

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

async function signingKeys(team, now) {
  if (certCache.team === team && now - certCache.at < CERTS_TTL_MS) return certCache.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs ${res.status}`);
  const { keys } = await res.json();
  certCache = { team, at: now, keys: Array.isArray(keys) ? keys : [] };
  return certCache.keys;
}

/** True when the request carries a valid Access token for this application. */
export async function verifyAccess(request, env, now = Date.now()) {
  const team = env.ACCESS_TEAM_DOMAIN || '';
  const aud = env.ACCESS_AUD || '';
  if (!TEAM.test(team) || !aud) return false;
  const token = request.headers.get('cf-access-jwt-assertion') || '';
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const header = b64urlJson(parts[0]);
    const claims = b64urlJson(parts[1]);
    if (header.alg !== 'RS256') return false;
    const jwk = (await signingKeys(team, now)).find((k) => k.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), signed))) return false;
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(aud)) return false;
    if (claims.iss !== `https://${team}`) return false;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return false;
    if (typeof claims.nbf === 'number' && claims.nbf * 1000 > now + 60_000) return false;
    return true;
  } catch {
    return false;
  }
}
