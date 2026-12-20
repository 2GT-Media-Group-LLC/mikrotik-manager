/**
 * Copying and downloading the remote site script (#567). The script holds the
 * site router's private key and is shown only once, so a copy or download
 * that didn't happen must be said, never swallowed: the user is pointed to
 * selecting the script and copying it by hand.
 */

export type SaveResult = { ok: true } | { ok: false; message: string };

const BY_HAND = 'The script is selected below instead: press Ctrl+C (⌘C on a Mac) to copy it.';

/** No clipboard API: browsers give it only to HTTPS pages and localhost, so a plain http LAN install has none. */
export const NO_CLIPBOARD = `This browser won't let MikroTik Manager copy here: the clipboard needs HTTPS or localhost. ${BY_HAND}`;
export const COPY_REFUSED = `Couldn't copy the script to the clipboard. ${BY_HAND}`;

/** Copy the script; `clipboard` is navigator.clipboard, which is missing outside a secure context. */
export async function copyScript(text: string, clipboard: Pick<Clipboard, 'writeText'> | undefined | null): Promise<SaveResult> {
  if (!clipboard || typeof clipboard.writeText !== 'function') return { ok: false, message: NO_CLIPBOARD };
  try {
    await clipboard.writeText(text);
    return { ok: true };
  } catch {
    return { ok: false, message: COPY_REFUSED };
  }
}

/** A download link, as much of one as this needs. */
export interface DownloadAnchor {
  href: string;
  download: string;
  rel: string;
  style: { display: string };
  click(): void;
  remove(): void;
}

/** What a download needs from the browser; browserDownloadEnv() is the real one. */
export interface DownloadEnv {
  createAnchor(): DownloadAnchor;
  /** Put the link in the page: some browsers (Firefox) ignore a click on one that isn't. */
  attach(a: DownloadAnchor): void;
  createObjectURL(b: Blob): string;
  revokeObjectURL(url: string): void;
  later(f: () => void, ms: number): void;
}

/**
 * How long the file stays available after the click. Freed straight away, a
 * download that starts a moment later (a browser asking where to save it)
 * fails with nothing said.
 */
export const REVOKE_AFTER_MS = 60_000;

export function browserDownloadEnv(): DownloadEnv {
  return {
    createAnchor: () => document.createElement('a'),
    attach: (a) => { document.body.appendChild(a as HTMLAnchorElement); },
    createObjectURL: (b) => URL.createObjectURL(b),
    revokeObjectURL: (u) => URL.revokeObjectURL(u),
    later: (f, ms) => { window.setTimeout(f, ms); },
  };
}

/** Download the script as a file: through a link in the page, its file freed only later. */
export function downloadScript(text: string, fileName: string, env: DownloadEnv = browserDownloadEnv()): SaveResult {
  let url: string | null = null;
  let a: DownloadAnchor | null = null;
  try {
    url = env.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a = env.createAnchor();
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    env.attach(a);
    a.click();
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: `Couldn't download the script (${(e as Error)?.message || 'the browser refused'}). Copy it instead, or select it below and press Ctrl+C (⌘C on a Mac).`,
    };
  } finally {
    a?.remove();
    const made = url;
    if (made !== null) env.later(() => env.revokeObjectURL(made), REVOKE_AFTER_MS);
  }
}
