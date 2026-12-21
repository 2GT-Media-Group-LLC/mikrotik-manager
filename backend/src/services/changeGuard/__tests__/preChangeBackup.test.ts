jest.mock('../../../config/database');
jest.mock('../../BackupService', () => ({ BackupService: jest.fn() }));

import { backupBeforeChange, KEEP_PER_DEVICE, PRE_CHANGE_TYPE } from '../preChangeBackup';
import { BackupService } from '../../BackupService';
import { query, queryOne } from '../../../config/database';
import { runInPreview } from '../../../utils/previewContext';

const mockedQuery = jest.mocked(query);
const mockedQueryOne = jest.mocked(queryOne);
const MockedService = jest.mocked(BackupService);

const deviceRow = {
  id: 7, name: 'sw1', ip_address: '192.0.2.7', ssh_port: 22, ssh_username: 'admin',
  ssh_password_encrypted: 'enc', api_username: 'admin', api_password_encrypted: 'enc', jump_host_id: null,
};
const meta = { kind: 'bridge.port.move', summary: 'Move ether3 to bridge2' };

let exportConfig: jest.Mock;
let createBackupFromContent: jest.Mock;
let deleteBackup: jest.Mock;
/** What queryOne answers: the setting, a recent backup, the device row. */
let setting: { value: unknown } | null;
let recent: { id: number } | null;
let olderPreChange: { id: number }[];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  setting = null;
  recent = null;
  olderPreChange = [];
  exportConfig = jest.fn().mockResolvedValue({ text: '/system identity\nset name=sw1\n', containsSecrets: false });
  createBackupFromContent = jest.fn().mockResolvedValue(101);
  deleteBackup = jest.fn().mockResolvedValue(undefined);
  MockedService.mockImplementation(() => ({
    exportConfig, createBackupFromContent, deleteBackup,
    includeSecretsSetting: jest.fn().mockResolvedValue(false),
  }) as unknown as BackupService);
  mockedQueryOne.mockImplementation(async (sql: string) => {
    if (sql.includes('app_settings')) return setting as never;
    if (sql.includes('FROM backups')) return recent as never;
    if (sql.includes('FROM devices')) return deviceRow as never;
    return null as never;
  });
  mockedQuery.mockImplementation(async (sql: string) => (sql.includes('OFFSET') ? olderPreChange : []) as never);
});

afterEach(() => jest.useRealTimers());

describe('backupBeforeChange (#515)', () => {
  it('saves a listed pre-change backup with the change in its note', async () => {
    await expect(backupBeforeChange(7, meta)).resolves.toBe('saved');
    expect(exportConfig).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), { includeSecrets: false });
    expect(createBackupFromContent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7 }), expect.any(String),
      'Before change: Move ether3 to bridge2', PRE_CHANGE_TYPE, false);
  });

  it('deletes pre-change backups beyond the newest ones kept, and only those', async () => {
    olderPreChange = [{ id: 3 }, { id: 2 }];
    await backupBeforeChange(7, meta);
    const pruneCall = mockedQuery.mock.calls.find(([sql]) => String(sql).includes('OFFSET'))!;
    expect(pruneCall[0]).toMatch(/backup_type = \$2/);
    expect(pruneCall[1]).toEqual([7, PRE_CHANGE_TYPE, KEEP_PER_DEVICE]);
    expect(deleteBackup.mock.calls).toEqual([[3], [2]]);
  });

  it('skips a backup restore and a firmware update', async () => {
    await expect(backupBeforeChange(7, { kind: 'backup.restore', summary: 'Restore x' })).resolves.toBe('skipped');
    await expect(backupBeforeChange(7, { kind: 'firmware.upgrade', summary: 'Upgrade' })).resolves.toBe('skipped');
    expect(exportConfig).not.toHaveBeenCalled();
  });

  it('skips when the setting is off', async () => {
    setting = { value: false };
    await expect(backupBeforeChange(7, meta)).resolves.toBe('skipped');
    expect(exportConfig).not.toHaveBeenCalled();
  });

  it('runs when the setting has never been saved', async () => {
    setting = null;
    await expect(backupBeforeChange(7, meta)).resolves.toBe('saved');
  });

  it('skips when the device has a restorable backup from the last few minutes', async () => {
    recent = { id: 55 };
    await expect(backupBeforeChange(7, meta)).resolves.toBe('skipped');
    const freshCall = mockedQueryOne.mock.calls.find(([sql]) => String(sql).includes('FROM backups'))!;
    expect(freshCall[0]).toMatch(/format = 'rsc'/);
    expect(exportConfig).not.toHaveBeenCalled();
  });

  it('does nothing in Review changes', async () => {
    const ctx = { steps: [], skippedDbWrites: 0 };
    await expect(runInPreview(ctx, () => backupBeforeChange(7, meta))).resolves.toBe('skipped');
    expect(mockedQueryOne).not.toHaveBeenCalled();
  });

  it('never throws when the export fails', async () => {
    exportConfig.mockRejectedValue(new Error('SSH connection refused'));
    await expect(backupBeforeChange(7, meta)).resolves.toBe('failed');
    expect(createBackupFromContent).not.toHaveBeenCalled();
  });

  it('gives up on a slow export, and does not save it when it finishes late', async () => {
    let finish!: (v: { text: string; containsSecrets: boolean }) => void;
    exportConfig.mockReturnValue(new Promise((r) => { finish = r; }));
    await expect(backupBeforeChange(7, meta, { budgetMs: 20 })).resolves.toBe('failed');
    finish({ text: 'late', containsSecrets: false });
    await new Promise((r) => setImmediate(r));
    expect(createBackupFromContent).not.toHaveBeenCalled();
  });

  it('keeps the backup when pruning fails', async () => {
    mockedQuery.mockRejectedValue(new Error('db gone'));
    await expect(backupBeforeChange(7, meta)).resolves.toBe('saved');
    expect(createBackupFromContent).toHaveBeenCalled();
  });
});
