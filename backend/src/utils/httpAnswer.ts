import type { ClientRequest } from 'http';

export const ANSWER_CUT_OFF = 'The server closed the connection in the middle of its answer';

/**
 * Make sure a request always comes to an end. Node reports an answer cut off
 * part-way on the answer, not on the request, and its timeout only counts
 * silence, so a server that closed early, or sent a byte now and then, left
 * the request waiting for good. Whatever read it with others in turn (every
 * DNS server, UniFi console and firewall) then stopped until a restart.
 *
 * `reject` may be called after the request has settled; a promise ignores that.
 * `maxMs`: the longest the whole exchange may take. Left out for an upload,
 * which takes as long as it takes.
 */
export function alwaysSettles(req: ClientRequest, reject: (e: Error) => void, maxMs?: number): void {
  const timer = maxMs === undefined ? undefined : setTimeout(() => {
    reject(new Error(`No complete answer within ${Math.round(maxMs / 1000)} seconds`));
    req.destroy();
  }, maxMs);
  req.on('error', reject);
  req.on('response', (res) => {
    res.on('error', () => reject(new Error(ANSWER_CUT_OFF)));
    res.on('close', () => { if (!res.complete) reject(new Error(ANSWER_CUT_OFF)); });
  });
  req.on('close', () => clearTimeout(timer));
}
