import type { UpgradeNotice } from '../services/api';

/** "1.1" of "1.1.0": before 1.2 the exact version wasn't recorded. */
const line = (v: string) => /^\d+\.\d+/.exec(v)?.[0] ?? v;

/** The one-line account of the last update, for the banner. */
export function upgradeSummary(n: UpgradeNotice): string {
  const moved = `MikroMan was updated from ${line(n.from)} to ${n.to}.`;
  return n.ok
    ? `${moved} It backed up its configuration first, in case you need to go back.`
    : `${moved} It couldn't back up its configuration first: ${n.error ?? 'the reason is in its log'}.`;
}

/** Which passphrase opens the backup, when it isn't one MikroMan made and can show. */
export function passphraseHint(n: UpgradeNotice): string | null {
  if (n.passphrase === 'saved') return 'It opens with the passphrase saved for scheduled backups at the time of the update.';
  if (n.passphrase === 'encryption-key') return 'It opens with your ENCRYPTION_KEY, as it was set when you updated.';
  return null;
}
