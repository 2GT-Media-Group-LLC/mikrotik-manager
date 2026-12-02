/**
 * The hotspot's portal pages (#517, from Ron): RouterOS's default pages, or
 * MikroTik Manager's. MTM's are a copy of the router's own page directory
 * with the login, status and logout pages replaced, so everything else
 * (redirects, md5.js for CHAP, errors.txt, the xml pages for WISPr) is the
 * router's. The profile's `html-directory-override` points at the copy;
 * RouterOS falls back to `html-directory` when it's empty or missing, so
 * switching back to the default only clears it.
 *
 * Each page is written whole, as one API value (5 KB tested on 7.25.2).
 */

type Row = Record<string, string>;
export type PortalTheme = 'routeros' | 'mtm';
export const MTM_PORTAL_DIR = 'mtm-hotspot';

const STYLE = `<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f1f5f9;color:#0f172a;padding:16px}
.c{width:100%;max-width:380px;background:#fff;border-radius:14px;box-shadow:0 10px 30px rgba(15,23,42,.12);padding:28px}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 18px;color:#64748b;font-size:14px}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 6px}
input{width:100%;padding:11px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:16px}
input:focus{outline:2px solid #2563eb;border-color:#2563eb}
button{width:100%;margin-top:18px;padding:12px;border:0;border-radius:8px;background:#2563eb;color:#fff;font-size:16px;font-weight:600}
.e{background:#fef2f2;color:#b91c1c;border-radius:8px;padding:10px;font-size:14px;margin-bottom:12px}
.s{font-size:13px;color:#64748b;text-align:center;margin-top:14px}a{color:#2563eb}
table{width:100%;font-size:14px;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid #e2e8f0}td+td{text-align:right}
@media (prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.c{background:#1e293b}
input{background:#0f172a;color:#e2e8f0;border-color:#334155}td{border-color:#334155}.e{background:#450a0a;color:#fecaca}}
</style>`;

const head = (title: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="pragma" content="no-cache">
<title>${title}</title>${STYLE}</head><body><div class="c">`;
const foot = '</div></body></html>';

/**
 * The login page. A voucher is a user name with no password, so the code is
 * the user name and the password field stays hidden until asked for. With
 * CHAP, the password is hashed in the browser by the router's md5.js.
 */
export const LOGIN_HTML = `${head('Wi-Fi login')}
$(if chap-id)<form name="sendin" action="$(link-login-only)" method="post" style="display:none">
<input type="hidden" name="username"><input type="hidden" name="password">
<input type="hidden" name="dst" value="$(link-orig)"><input type="hidden" name="popup" value="false"></form>
<script src="/md5.js"></script>
<script>function doLogin(){var f=document.login;document.sendin.username.value=f.username.value;
document.sendin.password.value=hexMD5('$(chap-id)'+f.password.value+'$(chap-challenge)');document.sendin.submit();return false;}</script>$(endif)
<h1>$(identity) Wi-Fi</h1><p>Enter your voucher code to get online.</p>
$(if error)<div class="e">$(error)</div>$(endif)
<form name="login" action="$(link-login-only)" method="post" $(if chap-id)onsubmit="return doLogin()"$(endif)>
<input type="hidden" name="dst" value="$(link-orig)"><input type="hidden" name="popup" value="false">
<label for="u">Voucher code</label><input id="u" name="username" value="$(username)" autocomplete="off" autocapitalize="characters" autofocus>
<div id="pw" style="display:none"><label for="p">Password</label><input id="p" name="password" type="password"></div>
<button type="submit">Connect</button></form>
<div class="s"><a href="#" onclick="document.getElementById('pw').style.display='block';document.querySelector('label[for=u]').textContent='User name';this.style.display='none';return false;">I have a user name and password</a>
$(if trial == 'yes')<br><a href="$(link-login-only)?dst=$(link-orig-esc)&amp;username=T-$(mac-esc)">Free trial</a>$(endif)</div>
${foot}`;

export const STATUS_HTML = `${head('Connected')}
$(if refresh-timeout)<meta http-equiv="refresh" content="$(refresh-timeout-secs)">$(endif)
<h1>You're online</h1><p>$(identity) Wi-Fi</p>
<table><tr><td>Address</td><td>$(ip)</td></tr><tr><td>Connected for</td><td>$(uptime)</td></tr>
$(if session-time-left)<tr><td>Time left</td><td>$(session-time-left)</td></tr>$(endif)
<tr><td>Downloaded</td><td>$(bytes-out-nice)</td></tr><tr><td>Uploaded</td><td>$(bytes-in-nice)</td></tr>
$(if remain-bytes-total)<tr><td>Data left</td><td>$(remain-bytes-total)</td></tr>$(endif)</table>
<form action="$(link-logout)" method="post"><input type="hidden" name="erase-cookie" value="on"><button type="submit">Log out</button></form>
${foot}`;

export const LOGOUT_HTML = `${head('Logged out')}
<h1>You're logged out</h1><p>$(identity) Wi-Fi</p>
<table><tr><td>Connected for</td><td>$(uptime)</td></tr><tr><td>Downloaded</td><td>$(bytes-out-nice)</td></tr><tr><td>Uploaded</td><td>$(bytes-in-nice)</td></tr></table>
<form action="$(link-login)" method="get"><button type="submit">Log in again</button></form>
${foot}`;

export const MTM_PAGES: Record<string, string> = { 'login.html': LOGIN_HTML, 'status.html': STATUS_HTML, 'logout.html': LOGOUT_HTML };

export interface PortalStep { command: string; params: Row; description: string }

/** The theme a profile shows: MTM's when its override points at MTM's directory. */
export function portalTheme(profile: Row): PortalTheme {
  return (profile['html-directory-override'] ?? '').replace(/^flash\//, '') === MTM_PORTAL_DIR ? 'mtm' : 'routeros';
}

/**
 * Switch one profile's pages. `files`: /file entries (name, type, contents
 * left out). MTM's pages are rewritten every time, so an MTM update reaches
 * routers on the next switch.
 */
export function planPortal(profile: Row, theme: PortalTheme, files: Row[]): PortalStep[] {
  const steps: PortalStep[] = [];
  if (theme === 'routeros') {
    if (profile['html-directory-override']) {
      steps.push({ command: '/ip/hotspot/profile/set', params: { '.id': profile['.id'], 'html-directory-override': '' }, description: `Show RouterOS's own pages on ${profile.name}` });
    }
    return steps;
  }
  const source = profile['html-directory'] || 'hotspot';
  const dir = `${source.startsWith('flash/') ? 'flash/' : ''}${MTM_PORTAL_DIR}`;
  const has = (n: string) => files.find((f) => f.name === n);
  if (!has(dir)) {
    if (!has(source)) throw new Error(`The router has no ${source} directory to copy the pages from. Reset the hotspot's pages first: /ip/hotspot/reset-html ${profile.name}`);
    steps.push({ command: '/file/copy', params: { '.id': has(source)!['.id'], name: dir }, description: `Copy the router's pages from ${source} to ${dir}` });
  }
  for (const [page, html] of Object.entries(MTM_PAGES)) {
    const path = `${dir}/${page}`;
    const f = has(path);
    steps.push(f
      ? { command: '/file/set', params: { '.id': f['.id'], contents: html }, description: `Write MikroTik Manager's ${page}` }
      : { command: '/file/add', params: { name: path, type: 'file', contents: html }, description: `Write MikroTik Manager's ${page}` });
  }
  if (profile['html-directory-override'] !== dir) {
    steps.push({ command: '/ip/hotspot/profile/set', params: { '.id': profile['.id'], 'html-directory-override': dir }, description: `Show MikroTik Manager's pages on ${profile.name}` });
  }
  return steps;
}

export const PORTAL_WRITE_COMMANDS = new Set(['/file/copy', '/file/set', '/file/add', '/ip/hotspot/profile/set']);
