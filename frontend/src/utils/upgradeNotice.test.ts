import { describe, expect, it } from 'vitest';
import type { UpgradeNotice } from '../services/api';
import { passphraseHint, upgradeSummary } from './upgradeNotice';

const n = (over: Partial<UpgradeNotice>): UpgradeNotice => ({ from: '1.1.0', to: '1.2.0', ok: true, at: '2027-01-02T10:00:00Z', backup_id: 7, passphrase: 'file', ...over });

describe('the notice after an update', () => {
  it('says what was backed up, or why not', () => {
    expect(upgradeSummary(n({}))).toBe('MikroMan was updated from 1.1 to 1.2.0. It backed up its configuration first, in case you need to go back.');
    expect(upgradeSummary(n({ ok: false, error: 'the disk is full' }))).toBe("MikroMan was updated from 1.1 to 1.2.0. It couldn't back up its configuration first: the disk is full.");
  });

  it('says which passphrase opens it, unless MikroMan made one to show', () => {
    expect(passphraseHint(n({ passphrase: 'saved' }))).toMatch(/scheduled backups/);
    expect(passphraseHint(n({ passphrase: 'encryption-key' }))).toMatch(/ENCRYPTION_KEY/);
    expect(passphraseHint(n({}))).toBeNull();
  });
});
