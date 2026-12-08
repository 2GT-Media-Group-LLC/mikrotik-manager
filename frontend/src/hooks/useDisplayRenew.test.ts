import { describe, expect, it } from 'vitest';
import { displayRenewDue, tokenIssuedAt } from './useDisplayRenew';

const tokenAt = (iatSec: number) => `h.${btoa(JSON.stringify({ iat: iatSec, display: true })).replace(/=+$/, '')}.s`;

describe('display session renewal (#581)', () => {
  const now = Date.UTC(2026, 11, 8, 12);
  it('reads when the token was issued', () => {
    expect(tokenIssuedAt(tokenAt(now / 1000))).toBe(now);
    expect(tokenIssuedAt('not-a-token')).toBeNull();
    expect(tokenIssuedAt(null)).toBeNull();
  });

  it('renews only a session a day old, not one just signed in', () => {
    expect(displayRenewDue(tokenAt(now / 1000 - 60), now)).toBe(false);
    expect(displayRenewDue(tokenAt(now / 1000 - 25 * 3600), now)).toBe(true);
    expect(displayRenewDue('garbage', now)).toBe(false);
  });
});
