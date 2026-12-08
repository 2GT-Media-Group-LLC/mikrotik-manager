import { useEffect } from 'react';
import { authApi } from '../services/api';
import { useAuthStore } from '../store/authStore';

/** How often a display checks whether its session is due for renewal. */
export const DISPLAY_RENEW_CHECK_MS = 3600_000;
/** A display session is renewed once it's this old. */
export const DISPLAY_RENEW_AFTER_MS = 24 * 3600_000;

/** When a session token was issued (ms), from its payload, or null. */
export function tokenIssuedAt(token: string | null): number | null {
  try {
    const part = token?.split('.')[1];
    if (!part) return null;
    const iat = (JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { iat?: number }).iat;
    return typeof iat === 'number' ? iat * 1000 : null;
  } catch {
    return null;
  }
}

/** True when a display's session should be swapped for a fresh one. */
export function displayRenewDue(token: string | null, now = Date.now()): boolean {
  const iat = tokenIssuedAt(token);
  return iat !== null && now - iat >= DISPLAY_RENEW_AFTER_MS;
}

/**
 * Keep a display signed in (#581). Its session lasts 30 days; once a day,
 * while the screen is on, it swaps it for a fresh one, so it never runs out.
 * Ending the account's sessions in Settings → Users & Roles still signs it out.
 */
export function useDisplayRenew(): void {
  const display = useAuthStore((s) => !!s.user?.display);
  useEffect(() => {
    if (!display) return;
    const check = () => {
      if (!displayRenewDue(useAuthStore.getState().token)) return;
      authApi.displayRenew()
        .then((r) => useAuthStore.getState().setToken(r.data.token))
        .catch(() => { /* a 401 is handled by the API client; otherwise try again next hour */ });
    };
    check();
    const timer = window.setInterval(check, DISPLAY_RENEW_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [display]);
}
