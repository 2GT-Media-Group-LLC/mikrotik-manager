/**
 * What the www service answers over plain HTTP (#736). Newer RouterOS can
 * turn off each part of its web server (/ip/service/webserver), so www can be
 * on just to renew a Let's Encrypt certificate. WebFig and the REST API are the
 * parts people sign in to. Null where the menu isn't there or can't be read:
 * www then answers with everything.
 */
export function plainSignIns(webserver: Record<string, string> | null | undefined): { webfig: boolean; rest: boolean } {
  const on = (k: string) => !['false', 'no'].includes(webserver?.[k] ?? '');
  return { webfig: on('webfig-plain'), rest: on('rest-plain') };
}
