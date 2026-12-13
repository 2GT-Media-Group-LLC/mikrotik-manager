import { utils as sshUtils } from 'ssh2';
import { inspectPrivateKey } from '../sshKeys';

// ssh2 now and then writes an Ed25519 key it can't read back (a public half
// with a leading zero byte, written as 31 bytes): about 1 in 270. ssh-keygen
// doesn't, and generateDeviceKeyPair already makes another; do the same here.
type Pair = { private: string; public: string };
function goodKey(make: () => Pair, passphrase?: string): Pair {
  for (let i = 0; i < 20; i++) {
    const k = make();
    if (!(sshUtils.parseKey(k.private, passphrase) instanceof Error)) return k;
  }
  throw new Error('ssh2 kept making unreadable keys');
}

describe('a key someone brings (#562)', () => {
  const plain = goodKey(() => sshUtils.generateKeyPairSync('ed25519', { comment: 'me@laptop' }));
  const locked = goodKey(() => sshUtils.generateKeyPairSync('ed25519', { passphrase: 'open sesame', cipher: 'aes256-ctr', comment: 'locked' }), 'open sesame');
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
