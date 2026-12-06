/**
 * PASSWORD_LOGIN=false counts SSO as configured when the configuration comes
 * from OIDC_* environment variables (#508 S2), not only from the database.
 */
jest.mock('../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn(async () => null) }));

import { passwordLoginEnabled } from '../passwordLogin';

const savedEnv = { ...process.env };
afterEach(() => { process.env = { ...savedEnv }; });
jest.spyOn(console, 'warn').mockImplementation(() => {});

it('turns password sign-in off when SSO is configured only in the environment', async () => {
  for (const k of Object.keys(process.env)) if (k.startsWith('OIDC_')) delete process.env[k];
  process.env.PASSWORD_LOGIN = 'false';
  expect(await passwordLoginEnabled()).toBe(true);
  Object.assign(process.env, { OIDC_ENABLED: 'on', OIDC_ISSUER_URL: 'https://idp.example', OIDC_CLIENT_ID: 'mtm' });
  expect(await passwordLoginEnabled()).toBe(false);
});
