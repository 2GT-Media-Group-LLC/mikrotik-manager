import { describe, expect, it } from 'vitest';
import { backupsAtOnce, backupsAtOnceChoices, describeBackupSchedule, parseBackupCron, scheduleToCron } from './backupSchedule';

describe('backup time display', () => {
  it('uses the browser hour cycle by default', () => {
    const schedule = parseBackupCron('30 14 * * *');
    expect(describeBackupSchedule(schedule, 'browser', 'en-US')).toBe('Every day at 02:30 PM');
    expect(describeBackupSchedule(schedule, 'browser', 'nb-NO')).toBe('Every day at 14:30');
  });

  it.each(['30 14 * * *', '0 0 * * 0', '45 23 28 * *'])('does not change the cron when formatting %s', (cron) => {
    const schedule = parseBackupCron(cron);
    const original = { ...schedule };
    describeBackupSchedule(schedule, '12h', 'en-GB');
    describeBackupSchedule(schedule, '24h', 'en-US');
    expect(schedule).toEqual(original);
    expect(scheduleToCron(schedule)).toBe(cron);
  });
});

describe('Backups at Once', () => {
  it('shows the default for a value the server would not use', () => {
    expect([undefined, 0, 21, 1.5, '3'].map(backupsAtOnce)).toEqual([4, 4, 4, 4, 4]);
    expect(backupsAtOnce(1)).toBe(1);
  });
  it('keeps a number set through the API in the list', () => {
    expect(backupsAtOnceChoices(4)).toEqual([1, 2, 3, 4, 6, 8, 12, 16, 20]);
    expect(backupsAtOnceChoices(5)).toContain(5);
  });
});
