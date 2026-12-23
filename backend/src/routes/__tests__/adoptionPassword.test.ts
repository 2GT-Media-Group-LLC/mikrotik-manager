jest.mock('../../config/database');
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { role: 'admin' }; next(); },
  requireWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
  fleetOnly: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/site', () => ({
  activeSite: (_req: unknown, _res: unknown, next: () => void) => next(),
  targetSite: () => ({ ok: true, siteId: 1 }),
}));
jest.mock('../../utils/siteAccess', () => ({
  roleOnDevice: async () => 'admin',
  roleAtLeast: () => true,
}));

const adopt = jest.fn(async () => ({ ok: true, steps: [] }));
jest.mock('../../services/DeviceAdoptionService', () => ({
  DeviceAdoptionService: jest.fn().mockImplementation(() => ({ adopt })),
}));

import request from 'supertest';
import express from 'express';
import adoptionRoutes from '../adoption';

function post(body: Record<string, unknown>) {
  const app = express();
  app.use(express.json());
  app.use('/api/adoption', adoptionRoutes);
  return request(app).post('/api/adoption/adopt')
    .send({ mac: 'AA:BB:CC:00:11:22', jumpHostId: 3, plan: { mode: 'dhcp' }, ...body });
}

// A device with no password (#648): older units, and ones reset without a
// printed password, come up as admin with none.
describe('POST /api/adoption/adopt passwords (#648)', () => {
  beforeEach(() => adopt.mockClear());

  it('refuses an empty password without a new one', async () => {
    const res = await post({ password: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/needs a new password/);
    expect(adopt).not.toHaveBeenCalled();
  });

  it('refuses a new password that is too short', async () => {
    const res = await post({ password: '', newPassword: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least 8 characters/);
    expect(adopt).not.toHaveBeenCalled();
  });

  it('adopts with an empty password and passes the new one on', async () => {
    const res = await post({ password: '', newPassword: 'long-enough-1' });
    expect(res.status).toBe(201);
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ password: '', newPassword: 'long-enough-1' }));
  });

  it('adopts with a printed password as before, setting nothing new', async () => {
    const res = await post({ password: 'sticker-pw', newPassword: '' });
    expect(res.status).toBe(201);
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ password: 'sticker-pw', newPassword: undefined }));
  });

  it('still refuses a missing password', async () => {
    const res = await post({});
    expect(res.status).toBe(400);
    expect(adopt).not.toHaveBeenCalled();
  });
});

// Opening the borrowed device's port is never assumed (#702).
describe('POST /api/adoption/adopt port and VLAN name (#702)', () => {
  beforeEach(() => adopt.mockClear());

  it('passes on only an explicit OK to open the port', async () => {
    await post({ password: 'sticker-pw' });
    expect(adopt).toHaveBeenLastCalledWith(expect.objectContaining({ preparePort: false }));
    await post({ password: 'sticker-pw', preparePort: 'yes' });
    expect(adopt).toHaveBeenLastCalledWith(expect.objectContaining({ preparePort: false }));
    await post({ password: 'sticker-pw', preparePort: true });
    expect(adopt).toHaveBeenLastCalledWith(expect.objectContaining({ preparePort: true }));
  });

  it('refuses a VLAN interface name RouterOS would trip over', async () => {
    const res = await post({ password: 'sticker-pw', plan: { mode: 'dhcp', vlanId: 10, vlanName: 'a,b' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/VLAN interface name/);
    expect(adopt).not.toHaveBeenCalled();
  });
});
