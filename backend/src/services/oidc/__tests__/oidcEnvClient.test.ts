/**
 * The discovered client is cached; a new secret from the environment must
 * build a new one (#508 S3). The cached client already holds the secret, so
 * the cache compares it in memory; it is never logged or stored.
 */
jest.mock('../../../config/redis', () => ({ redis: { set: jest.fn(async () => 'OK') } }));
const mockQueryOne = jest.fn();
jest.mock('../../../config/database', () => ({ query: jest.fn(), queryOne: (...a: unknown[]) => mockQueryOne(...a) }));
jest.mock('../../../utils/sessionState', () => ({ endAllSessions: jest.fn() }));
const mockDiscovery = jest.fn(async () => ({}));
const mockBasic = jest.fn((s: string) => `basic:${s}`);
jest.mock('openid-client', () => ({
  randomState: () => 'st', randomNonce: () => 'n', randomPKCECodeVerifier: () => 'v',
  calculatePKCECodeChallenge: async () => 'c',
  ClientSecretBasic: (s: string) => mockBasic(s), None: () => 'none', allowInsecureRequests: 'insecure',
  discovery: (...a: unknown[]) => (mockDiscovery as (...x: unknown[]) => Promise<unknown>)(...a),
  buildAuthorizationUrl: () => new URL('https://idp/authorize'),
}));

import { beginLogin, resetOidcClientCache } from '../OidcService';

const savedEnv = { ...process.env };
beforeEach(() => {
  for (const k of Object.keys(process.env)) if (k.startsWith('OIDC_')) delete process.env[k];
  mockQueryOne.mockReset().mockResolvedValue({ value: { enabled: true, issuer_url: 'https://idp.example', client_id: 'mtm' } });
  mockDiscovery.mockClear();
  mockBasic.mockClear();
  resetOidcClientCache();
});
afterEach(() => { process.env = { ...savedEnv }; });

const start = () => beginLogin('https://mtm/api/auth/oidc/callback', '/dashboard', 'B');

it('builds a new client when the secret in the environment changes, and only then', async () => {
  process.env.OIDC_CLIENT_SECRET = 'one';
  await start();
  await start();
  expect(mockDiscovery).toHaveBeenCalledTimes(1);
  expect(mockBasic).toHaveBeenLastCalledWith('one');

  process.env.OIDC_CLIENT_SECRET = 'two';
  await start();
  expect(mockDiscovery).toHaveBeenCalledTimes(2);
  expect(mockBasic).toHaveBeenLastCalledWith('two');
});

it('uses the client id and issuer from the environment too', async () => {
  process.env.OIDC_CLIENT_ID = 'env-client';
  process.env.OIDC_ISSUER_URL = 'https://env-idp.example';
  await start();
  expect(mockDiscovery).toHaveBeenCalledWith(new URL('https://env-idp.example'), 'env-client', undefined, 'none', undefined);
});
