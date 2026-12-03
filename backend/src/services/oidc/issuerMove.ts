/**
 * Moving SSO accounts to a provider's new issuer (#559). Accounts are linked by
 * the token's issuer and subject; when the identity provider moves to a new
 * address its issuer changes, the subjects stay, and the accounts no longer
 * match. An admin moves them: each account keeps its id, role and sites.
 *
 * An account whose subject already has an account under the new issuer (one
 * auto-provisioned at the first failed sign-in) isn't moved: the admin decides
 * which of the two to keep.
 */

export interface LinkedAccount { id: number; username: string; subject: string }

export function planIssuerMove(
  from: LinkedAccount[],
  atNewIssuer: LinkedAccount[],
): { move: LinkedAccount[]; conflicts: { username: string; existing: string }[] } {
  const taken = new Map(atNewIssuer.map((a) => [a.subject, a.username]));
  const move: LinkedAccount[] = [];
  const conflicts: { username: string; existing: string }[] = [];
  for (const a of from) {
    const existing = taken.get(a.subject);
    if (existing !== undefined) conflicts.push({ username: a.username, existing });
    else move.push(a);
  }
  return { move, conflicts };
}
