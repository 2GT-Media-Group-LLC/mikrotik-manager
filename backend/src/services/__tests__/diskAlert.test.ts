jest.mock('../AlertService', () => ({ alertService: { getRule: jest.fn(), dispatch: jest.fn() } }));
jest.mock('../diskSpace', () => ({ diskSpace: jest.fn(), recordingPaused: jest.fn() }));

import { alertService } from '../AlertService';
import { diskSpace, recordingPaused } from '../diskSpace';
import { checkDiskSpace } from '../diskAlert';

const dispatch = alertService.dispatch as jest.Mock;
const setup = (usedPercent: number, threshold: number | null, paused = false) => {
  (diskSpace as jest.Mock).mockResolvedValue({ total: 100 * 1024 ** 3, free: 6 * 1024 ** 3, usedPercent });
  (recordingPaused as jest.Mock).mockResolvedValue(paused);
  (alertService.getRule as jest.Mock).mockResolvedValue({ threshold });
};

describe('the disk space alert (#771)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('fires at the threshold, 90% when none is set', async () => {
    setup(89, null); await checkDiskSpace();
    setup(90, 95); await checkDiskSpace();
    expect(dispatch).not.toHaveBeenCalled();
    setup(90, null); await checkDiskSpace();
    expect(dispatch).toHaveBeenCalledWith('disk_space_low', expect.stringContaining('90% full, with 6.0 GB free'), { cooldownKey: 'disk_space_low' });
  });

  it('says when recording has paused, whatever the threshold, on its own cooldown', async () => {
    setup(94, 99, true); await checkDiskSpace();
    expect(dispatch).toHaveBeenCalledWith('disk_space_low', expect.stringContaining('not being recorded'), { cooldownKey: 'disk_space_low:paused' });
  });

  it('says nothing when the disk cannot be read', async () => {
    (diskSpace as jest.Mock).mockResolvedValue(null);
    await checkDiskSpace();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
