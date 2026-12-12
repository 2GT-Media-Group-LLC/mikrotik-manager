import { encrypt } from './crypto';
import { inspectPrivateKey } from './sshKeys';

/**
 * An SSH key in a request body (#562): `ssh_private_key` (and
 * `ssh_key_passphrase`) to set one, `clear_ssh_key: true` to remove it.
 * Checked and encrypted here; null when the body says nothing about a key.
 */
export function sshKeyFromBody(body: unknown):
  | { set: { privateKey: string; passphrase: string | null; fingerprint: string; publicKey: string } }
  | { clear: true }
  | { error: string }
  | null {
  const b = (body ?? {}) as { ssh_private_key?: unknown; ssh_key_passphrase?: unknown; clear_ssh_key?: unknown };
  if (typeof b.ssh_private_key === 'string' && b.ssh_private_key.trim()) {
    const passphrase = typeof b.ssh_key_passphrase === 'string' && b.ssh_key_passphrase ? b.ssh_key_passphrase : null;
    const r = inspectPrivateKey(b.ssh_private_key, passphrase);
    if (!r.ok) return { error: r.error };
    return {
      set: {
        privateKey: encrypt(b.ssh_private_key.trim() + '\n'),
        // Only a key that has one keeps it: a passphrase typed for a plain key opens nothing.
        passphrase: r.encrypted && passphrase ? encrypt(passphrase) : null,
        fingerprint: r.fingerprint,
        publicKey: r.publicKey,
      },
    };
  }
  if (b.clear_ssh_key === true) return { clear: true };
  return null;
}
