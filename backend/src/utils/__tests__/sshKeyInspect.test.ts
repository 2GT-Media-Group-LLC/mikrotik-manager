import { utils as sshUtils } from 'ssh2';
import { inspectPrivateKey } from '../sshKeys';

describe('a key someone brings (#562)', () => {
  const plain = sshUtils.generateKeyPairSync('ed25519', { comment: 'me@laptop' });
  const locked = sshUtils.generateKeyPairSync('ed25519', { passphrase: 'open sesame', cipher: 'aes256-ctr', comment: 'locked' });
  const rsa = sshUtils.generateKeyPairSync('rsa', { bits: 2048 });

  it('reads a plain key and gives its public half', () => {
    const r = inspectPrivateKey(plain.private);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.keyType).toBe('ssh-ed25519');
      expect(plain.public.startsWith(r.publicKey)).toBe(true);
      expect(r.fingerprint).toMatch(/^SHA256:/);
      expect(r.encrypted).toBe(false);
    }
    expect(inspectPrivateKey(rsa.private)).toMatchObject({ ok: true, keyType: 'ssh-rsa' });
  });

  it('asks for the passphrase, refuses a wrong one, opens with the right one', () => {
    expect(inspectPrivateKey(locked.private)).toEqual({ ok: false, error: 'This key has a passphrase: enter it too.' });
    expect(inspectPrivateKey(locked.private, 'nope')).toMatchObject({ ok: false, error: expect.stringMatching(/passphrase doesn/) });
    expect(inspectPrivateKey(locked.private, 'open sesame')).toMatchObject({ ok: true, encrypted: true });
  });

  it('refuses a public key and junk', () => {
    expect(inspectPrivateKey(plain.public)).toMatchObject({ ok: false, error: expect.stringMatching(/public key/) });
    expect(inspectPrivateKey('hello')).toMatchObject({ ok: false });
    expect(inspectPrivateKey('  ')).toMatchObject({ ok: false });
  });
});
