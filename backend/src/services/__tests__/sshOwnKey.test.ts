jest.mock('../../config/database', () => ({ queryOne: jest.fn(), query: jest.fn() }));
jest.mock('../../utils/crypto', () => ({ decrypt: (s: string) => s.replace(/^enc:/, ''), encrypt: (s: string) => `enc:${s}` }));

import { queryOne } from '../../config/database';
import { resolveAuth } from '../sshExec';

const q = queryOne as jest.Mock;
const device = { id: 5, name: 'sw', ip_address: '10.0.0.5', ssh_username: 'mtm', ssh_password_encrypted: 'enc:pw', jump_host_id: null };

/** Answers by table: the generated key, then the device's own key. */
function rows(generated: unknown, own: unknown) {
  q.mockImplementation((sql: string) => Promise.resolve(/device_ssh_keys/.test(sql) ? generated : own));
}

describe('a key the user brings (#562)', () => {
  it('logs in with it, passphrase too, before the password', async () => {
    rows(null, { ssh_private_key_encrypted: 'enc:KEY', ssh_key_passphrase_encrypted: 'enc:pass' });
    await expect(resolveAuth(device)).resolves.toEqual({ username: 'mtm', auth: { privateKey: 'KEY', passphrase: 'pass' }, kind: 'key' });
  });

  it('leaves the passphrase out when the key has none', async () => {
    rows(null, { ssh_private_key_encrypted: 'enc:KEY', ssh_key_passphrase_encrypted: null });
    await expect(resolveAuth(device)).resolves.toMatchObject({ auth: { privateKey: 'KEY' }, kind: 'key' });
  });

  it('keeps a verified generated key first', async () => {
    rows({ private_key_encrypted: 'enc:GEN', ssh_username: null, status: 'verified' }, { ssh_private_key_encrypted: 'enc:KEY' });
    await expect(resolveAuth(device)).resolves.toMatchObject({ auth: { privateKey: 'GEN' } });
  });

  it('falls back to the password without one', async () => {
    rows(null, { ssh_private_key_encrypted: null });
    await expect(resolveAuth(device)).resolves.toMatchObject({ auth: { password: 'pw' }, kind: 'password' });
  });
});
