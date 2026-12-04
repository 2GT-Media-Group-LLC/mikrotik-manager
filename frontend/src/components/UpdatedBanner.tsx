import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { systemApi } from '../services/api';
import { APP_VERSION } from '../version';

const plain = (v: string) => v.trim().replace(/^v/i, '').split(/\s/)[0];

/**
 * The version the server runs, when it isn't the one this page was built for:
 * the page was loaded before an upgrade, and keeps running the old code (an
 * old page with a new server shows new things half-way, such as an alert rule
 * with no label, Discussion #85). Checked on load, every five minutes and when
 * the window comes back into focus.
 */
export function useServerVersionMismatch(): string | null {
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      systemApi.version()
        .then((r) => { if (!cancelled && r.data?.version) setServer(r.data.version); })
        .catch(() => { /* offline or signed out: nothing to say */ });
    };
    check();
    const timer = window.setInterval(check, 5 * 60_000);
    window.addEventListener('focus', check);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener('focus', check); };
  }, []);
  return server && plain(server) !== plain(APP_VERSION) ? plain(server) : null;
}

/** Reloaded once for this server version already, in this tab. */
const RELOADED_KEY = 'mtm-reloaded-for';
function reloadedFor(): string | null {
  try { return sessionStorage.getItem(RELOADED_KEY); } catch { return null; }
}
function reloadFor(version: string): void {
  try { sessionStorage.setItem(RELOADED_KEY, version); } catch { /* private mode: reload anyway */ }
  window.location.reload();
}

/**
 * "MikroTik Manager was updated": reload to get the new version. Still out of
 * date after a reload, the web container (nginx) wasn't updated, only the
 * backend, and reloading again won't help: it says so.
 */
export default function UpdatedBanner() {
  const newer = useServerVersionMismatch();
  if (!newer) return null;
  const stuck = reloadedFor() === newer;
  return (
    <div className="flex items-center justify-between gap-3 bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 px-4 py-2 text-sm text-blue-900 dark:text-blue-100">
      {stuck ? (
        <span>
          The server runs MikroTik Manager <span className="font-semibold">{newer}</span>, but the web interface is
          still the older version: its container wasn&apos;t updated. On the host, run{' '}
          <code className="font-mono text-xs">docker compose pull &amp;&amp; docker compose up -d</code>, or rebuild it if you
          build from source.
        </span>
      ) : (
        <>
          <span>
            MikroTik Manager was updated to <span className="font-semibold">{newer}</span>. This page is still the
            older version; reload it to use the new one.
          </span>
          <button onClick={() => reloadFor(newer)}
            className="shrink-0 bg-blue-600 hover:bg-blue-700 text-white text-xs px-3 py-1 rounded font-medium inline-flex items-center gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" />Reload
          </button>
        </>
      )}
    </div>
  );
}

/**
 * A wall screen (topology viewer) has nobody to click Reload: it reloads
 * itself, once per new version, so a web container left on the old version
 * can't make it reload over and over.
 */
export function AutoReloadOnUpdate() {
  const newer = useServerVersionMismatch();
  useEffect(() => {
    if (newer && reloadedFor() !== newer) reloadFor(newer);
  }, [newer]);
  return null;
}
