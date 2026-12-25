/**
 * Whether an edited backup destination points at another server than its saved
 * login was entered for: another S3 endpoint, or another SFTP host, port or
 * pinned host key. Forgetting the pinned key counts, as the next connection
 * would trust whoever answers. The form checks the same before saving
 * (frontend/src/utils/destinationMoved.ts); keep the two in step.
 */
export function destinationMoved(type: string, before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const text = (v: unknown) => String(v ?? '').trim();
  if (type === 's3') return text(before.endpoint) !== text(after.endpoint);
  if (type !== 'sftp') return false;
  return text(before.host) !== text(after.host)
    || (Number(before.port) || 22) !== (Number(after.port) || 22)
    || (text(before.hostKey) !== '' && text(before.hostKey) !== text(after.hostKey));
}
