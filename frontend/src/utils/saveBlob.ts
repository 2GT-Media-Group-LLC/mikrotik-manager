/** Save a file the server sent, through a link in the page. Its memory is freed a little later: Safari reads it after the click. */
export function saveBlob(data: Blob, fileName: string): void {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Why a download failed. The server's reason arrives as a file too, since that's what was asked for. */
export async function blobErrorMessage(err: unknown, fallback: string): Promise<string> {
  const body = (err as { response?: { data?: unknown } })?.response?.data;
  if (body instanceof Blob) {
    try {
      const { error } = JSON.parse(await body.text()) as { error?: unknown };
      if (typeof error === 'string' && error) return error;
    } catch { /* not JSON: a proxy's error page */ }
  }
  return err instanceof Error && err.message ? `${fallback}: ${err.message}` : `${fallback}.`;
}
