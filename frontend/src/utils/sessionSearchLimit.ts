/** Session Search Limit (#684): the server takes 10 to 120 seconds, 25 by default (backend/src/utils/sessionSearchLimit.ts). */
const DEFAULT_SEC = 25;
const CHOICES = [25, 45, 60, 90, 120];

export function sessionSearchLimit(saved: unknown): number {
  return typeof saved === 'number' && Number.isInteger(saved) && saved >= 10 && saved <= 120 ? saved : DEFAULT_SEC;
}

/** The choices, with a saved number that isn't one of them (set through the API) kept in the list. */
export function sessionSearchChoices(saved: unknown): number[] {
  return [...new Set([...CHOICES, sessionSearchLimit(saved)])].sort((a, b) => a - b);
}
