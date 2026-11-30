jest.mock('../../config/database');
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { role: 'admin' }; next(); },
  requireWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
  fleetOnly: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const state = { adopting: false, cleanupOrphans: jest.fn(async () => 2) };
jest.mock('../../services/DeviceAdoptionService', () => ({
  DeviceAdoptionService: jest.fn().mockImplementation(() => ({
    get adopting() { return state.adopting; },
    cleanupOrphans: state.cleanupOrphans,
  })),
}));

import request from 'supertest';
import express from 'express';
import adoptionRoutes from '../adoption';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/adoption', adoptionRoutes);
  return app;
}

describe('POST /api/adoption/cleanup', () => {
  beforeEach(() => { state.adopting = false; state.cleanupOrphans.mockClear(); });

  it('sweeps leftover temporary addresses and says how many', async () => {
    const res = await request(makeApp()).post('/api/adoption/cleanup');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ removed: 2 });
    expect(state.cleanupOrphans).toHaveBeenCalledTimes(1);
  });

  it('waits while an adoption is running, so its own temporary address stays', async () => {
    state.adopting = true;
    const res = await request(makeApp()).post('/api/adoption/cleanup');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/adoption is running/);
    expect(state.cleanupOrphans).not.toHaveBeenCalled();
  });
});
