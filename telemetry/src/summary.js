/**
 * GET /summary (HTML) and /summary.json: what the check-ins add up to.
 * Private: index.js only calls this after verifyAccess.
 *
 * An install is active when it checked in within `activeDays`, stale up to
 * `goneDays`, and gone after that. "Gone" installs are still counted in the
 * total; only removing one by hand (remove.js) deletes it.
 */

const DAY_MS = 86_400_000;
export const DEVICE_BUCKETS = [[0, 5], [6, 20], [21, 50], [51, 200], [201, Infinity]];

const iso = (ms) => new Date(ms).toISOString();

function median(sorted) {
  if (sorted.length === 0) return 0;
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : Math.round((sorted[m - 1] + sorted[m]) / 2);
}

export function bucketLabel([lo, hi]) {
  return hi === Infinity ? `${lo}+` : `${lo}–${hi}`;
}

/** Compare 1.2.0-beta.10 and friends, newest first. */
export function compareVersionsDesc(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split('-');
    const nums = core.split('.').map(Number);
    // A release sorts above its own pre-releases.
    const preRank = pre ? Number(pre.split('.')[1] ?? 0) : Infinity;
    return [...nums, preRank];
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
}

export async function buildSummary(db, { now = Date.now(), activeDays = 30, goneDays = 90, weeks = 26 } = {}) {
  const activeSince = iso(now - activeDays * DAY_MS);
  const goneBefore = iso(now - goneDays * DAY_MS);
  const weeksSince = iso(now - weeks * 7 * DAY_MS).slice(0, 10);

  const counts = await db.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(last_seen >= ?1), 0) AS active,
            COALESCE(SUM(last_seen < ?1 AND last_seen >= ?2), 0) AS stale,
            COALESCE(SUM(last_seen < ?2), 0) AS gone
       FROM installs`,
  ).bind(activeSince, goneBefore).first();

  const { results: active } = await db.prepare(
    `SELECT version, devices, sites, clients FROM installs WHERE last_seen >= ?1`,
  ).bind(activeSince).all();

  const { results: weekly } = await db.prepare(
    `SELECT date(day, 'weekday 0', '-6 days') AS week, COUNT(DISTINCT install_id) AS installs
       FROM reports WHERE day >= ?1 GROUP BY week ORDER BY week`,
  ).bind(weeksSince).all();

  const { results: fresh } = await db.prepare(
    `SELECT date(substr(first_seen, 1, 10), 'weekday 0', '-6 days') AS week, COUNT(*) AS n
       FROM installs WHERE first_seen >= ?1 GROUP BY week`,
  ).bind(weeksSince).all();

  const { results: installs } = await db.prepare(
    `SELECT install_id, first_seen, last_seen, version, devices, sites, clients, reports
       FROM installs ORDER BY last_seen DESC LIMIT 200`,
  ).all();

  const sum = (k) => active.reduce((t, r) => t + r[k], 0);
  const sorted = (k) => active.map((r) => r[k]).sort((a, b) => a - b);
  const stat = (k) => {
    const s = sorted(k);
    return { total: sum(k), median: median(s), max: s.length ? s[s.length - 1] : 0 };
  };

  const versionCounts = new Map();
  for (const r of active) versionCounts.set(r.version, (versionCounts.get(r.version) ?? 0) + 1);
  const versions = [...versionCounts.entries()]
    .map(([version, n]) => ({ version, installs: n }))
    .sort((a, b) => compareVersionsDesc(a.version, b.version));

  const freshByWeek = new Map(fresh.map((r) => [r.week, r.n]));
  const status = (lastSeen) => (lastSeen >= activeSince ? 'active' : lastSeen >= goneBefore ? 'stale' : 'gone');

  return {
    generated_at: iso(now),
    thresholds: { active_days: activeDays, gone_days: goneDays },
    installs: { total: counts.total, active: counts.active, stale: counts.stale, gone: counts.gone },
    active: { devices: stat('devices'), sites: stat('sites'), clients: stat('clients') },
    device_sizes: DEVICE_BUCKETS.map((b) => ({
      label: bucketLabel(b),
      installs: active.filter((r) => r.devices >= b[0] && r.devices <= b[1]).length,
    })),
    versions,
    weekly: weekly.map((w) => ({ week: w.week, installs: w.installs, new: freshByWeek.get(w.week) ?? 0 })),
    recent: installs.map((r) => ({ ...r, status: status(r.last_seen) })),
  };
}

/** The pages' shared look. */
export const PAGE_STYLE = `<style>
  :root { --bg:#f7f7f8; --card:#fff; --text:#1d1d21; --muted:#6b6b76; --line:#e3e3e8; --accent:#2f6fde;
          --active:#1f8a4c; --stale:#b7791f; --gone:#9a9aa3; color-scheme: light; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#141417; --card:#1d1d22; --text:#ececf1; --muted:#9a9aa6; --line:#2e2e35; --accent:#6c9cf0;
            --active:#4cc283; --stale:#e0a84a; --gone:#6e6e78; color-scheme: dark; }
  }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 system-ui, sans-serif; }
  main { max-width:1100px; margin:0 auto; padding:24px 16px 48px; }
  h1 { font-size:22px; margin:0 0 4px; } h2 { font-size:15px; margin:28px 0 10px; }
  .sub { color:var(--muted); margin:0 0 20px; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:12px; }
  .tile { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .label { color:var(--muted); font-size:12px; } .value { font-size:24px; font-weight:600; font-variant-numeric:tabular-nums; }
  .note { color:var(--muted); font-size:12px; }
  .grid2 { display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:4px 14px 10px; overflow-x:auto; }
  table { border-collapse:collapse; width:100%; }
  th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
  th { font-weight:500; } thead th { color:var(--muted); font-size:12px; font-weight:500; }
  td.n, th.n { text-align:right; font-variant-numeric:tabular-nums; }
  td.bar { width:60%; } td.bar span { display:block; height:10px; border-radius:3px; background:var(--accent); min-width:2px; }
  .mono { font-family:ui-monospace, monospace; font-size:12px; }
  .st { font-size:12px; font-weight:600; } .st.active { color:var(--active); } .st.stale { color:var(--stale); } .st.gone { color:var(--gone); }
  .actions { display:flex; gap:10px; align-items:center; margin:10px 0 4px; }
  button, .button { font:inherit; padding:6px 12px; border-radius:7px; border:1px solid var(--line); background:var(--card);
           color:var(--text); cursor:pointer; text-decoration:none; }
  button.danger { background:#c0392b; border-color:#c0392b; color:#fff; }
  input[type=checkbox] { margin:0; }
  .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); }
</style>`;

export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => Number(n).toLocaleString('en-US');
const ago = (ts, now) => {
  const d = Math.floor((now - Date.parse(ts)) / DAY_MS);
  return d <= 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`;
};

function bars(rows, label, value) {
  const max = Math.max(1, ...rows.map(value));
  return rows.map((r) => `
      <tr><th scope="row">${esc(label(r))}</th>
        <td class="bar"><span style="width:${(value(r) / max) * 100}%"></span></td>
        <td class="n">${num(value(r))}</td></tr>`).join('');
}

export function renderSummary(s) {
  const now = Date.parse(s.generated_at);
  const tile = (label, value, note = '') =>
    `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</div>`;
  const statNote = (st) => `median ${num(st.median)} · largest ${num(st.max)}`;
  const weekMax = Math.max(1, ...s.weekly.map((w) => w.installs));

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>MTM Telemetry</title>
${PAGE_STYLE}</head>
<body><main>
  <h1>MikroTik Manager telemetry</h1>
  <p class="sub">Installs that opted in. Active: checked in within ${s.thresholds.active_days} days;
    stale: ${s.thresholds.active_days}–${s.thresholds.gone_days} days; gone: longer. Updated ${esc(s.generated_at.slice(0, 16).replace('T', ' '))} UTC.</p>

  <div class="tiles">
    ${tile('Active installs', num(s.installs.active), `${num(s.installs.total)} ever`)}
    ${tile('Stale', num(s.installs.stale))}
    ${tile('Gone', num(s.installs.gone))}
    ${tile('Devices (active)', num(s.active.devices.total), statNote(s.active.devices))}
    ${tile('Sites (active)', num(s.active.sites.total), statNote(s.active.sites))}
    ${tile('Clients (active)', num(s.active.clients.total), statNote(s.active.clients))}
  </div>

  <div class="grid2">
    <section><h2>Versions (active installs)</h2><div class="card"><table><tbody>
      ${s.versions.length ? bars(s.versions, (r) => r.version, (r) => r.installs) : '<tr><td>No active installs yet.</td></tr>'}
    </tbody></table></div></section>
    <section><h2>Fleet size (devices per active install)</h2><div class="card"><table><tbody>
      ${bars(s.device_sizes, (r) => r.label, (r) => r.installs)}
    </tbody></table></div></section>
  </div>

  <section><h2>Installs checking in, by week</h2><div class="card"><table>
    <thead><tr><th>Week of</th><th></th><th class="n">Installs</th><th class="n">New</th></tr></thead><tbody>
    ${s.weekly.length ? s.weekly.map((w) => `<tr><th scope="row">${esc(w.week)}</th>
        <td class="bar"><span style="width:${(w.installs / weekMax) * 100}%"></span></td>
        <td class="n">${num(w.installs)}</td><td class="n">${num(w.new)}</td></tr>`).join('')
      : '<tr><td colspan="4">No check-ins yet.</td></tr>'}
  </tbody></table></div></section>

  <section><h2>Latest check-ins</h2>
  <form method="get" action="/summary/remove"><div class="card"><table>
    <thead><tr><th><span class="sr">Select</span></th><th>Install</th><th>Status</th><th>Last check-in</th><th>First seen</th><th>Version</th>
      <th class="n">Devices</th><th class="n">Sites</th><th class="n">Clients</th><th class="n">Reports</th></tr></thead><tbody>
    ${s.recent.length ? s.recent.map((r) => `<tr>
      <td><input type="checkbox" name="id" value="${esc(r.install_id)}" aria-label="Select ${esc(r.install_id.slice(0, 8))}"></td>
      <td class="mono" title="${esc(r.install_id)}">${esc(r.install_id.slice(0, 8))}</td>
      <td><span class="st ${esc(r.status)}">${esc(r.status)}</span></td>
      <td>${esc(ago(r.last_seen, now))}</td><td>${esc(r.first_seen.slice(0, 10))}</td><td>${esc(r.version)}</td>
      <td class="n">${num(r.devices)}</td><td class="n">${num(r.sites)}</td><td class="n">${num(r.clients)}</td><td class="n">${num(r.reports)}</td>
    </tr>`).join('') : '<tr><td colspan="10">No check-ins yet.</td></tr>'}
  </tbody></table></div>
  ${s.recent.length ? '<div class="actions"><button type="submit">Remove selected…</button><span class="note">For test installs that will never check in again. You confirm on the next page.</span></div>' : ''}
  </form></section>
</main></body></html>`;
}

/** ?active=30&gone=90, within sane bounds. */
export function thresholdsFrom(url) {
  const pick = (name, fallback) => {
    const v = Number(url.searchParams.get(name));
    return Number.isInteger(v) && v >= 1 && v <= 3650 ? v : fallback;
  };
  const activeDays = pick('active', 30);
  const goneDays = Math.max(activeDays, pick('gone', 90));
  return { activeDays, goneDays };
}
