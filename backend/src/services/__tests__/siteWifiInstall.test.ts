const mockQuery = jest.fn();
const mockQueryOne = jest.fn();
jest.mock('../../config/database', () => ({
  query: (...a: unknown[]) => mockQuery(...a),
  queryOne: (...a: unknown[]) => mockQueryOne(...a),
}));

import { siteWifiInstall, resetSiteWifiInstallCache } from '../siteWifiInstall';

beforeEach(() => { resetSiteWifiInstallCache(); mockQuery.mockReset().mockResolvedValue([]); mockQueryOne.mockReset(); });

describe('siteWifiInstall', () => {
  it('makes the mark once, keeps it, and reads it back', async () => {
    let stored: unknown = null;
    mockQueryOne.mockImplementation(async () => (stored === null ? null : { value: stored }));
    mockQuery.mockImplementation(async (_sql: string, [, v]: [string, string]) => { stored = JSON.parse(v); return []; });
    const id = await siteWifiInstall();
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(mockQuery.mock.calls[0][0]).toMatch(/ON CONFLICT \(key\) DO NOTHING/);
    expect(await siteWifiInstall()).toBe(id);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('uses the one already stored', async () => {
    mockQueryOne.mockResolvedValue({ value: '0a1b2c3d' });
    expect(await siteWifiInstall()).toBe('0a1b2c3d');
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
