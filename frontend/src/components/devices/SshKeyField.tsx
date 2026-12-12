import { useState } from 'react';
import { KeyRound } from 'lucide-react';

/**
 * An SSH key the user brings (#562), for a device or a credential preset: the
 * private key and its passphrase. The saved one is never sent back, only its
 * fingerprint, so it can be kept, replaced or removed.
 */
export interface SshKeyValue {
  /** A new key to save; '' = none given. */
  key: string;
  passphrase: string;
  /** Remove the saved key. */
  clear: boolean;
}

export const EMPTY_SSH_KEY: SshKeyValue = { key: '', passphrase: '', clear: false };

/** The request fields for a value: a new key, removing the saved one, or nothing. */
export function sshKeyFields(v: SshKeyValue): { ssh_private_key?: string; ssh_key_passphrase?: string; clear_ssh_key?: boolean } {
  if (v.key.trim()) return { ssh_private_key: v.key, ...(v.passphrase ? { ssh_key_passphrase: v.passphrase } : {}) };
  if (v.clear) return { clear_ssh_key: true };
  return {};
}

export default function SshKeyField({ saved, value, onChange, disabled }: {
  /** The saved key's fingerprint; null when there's none. */
  saved: string | null | undefined;
  value: SshKeyValue;
  onChange: (v: SshKeyValue) => void;
  disabled?: boolean;
}) {
  const [replacing, setReplacing] = useState(false);
  const showSaved = !!saved && !replacing && !value.clear;

  return (
    <div className="space-y-2">
      <label className="label flex items-center gap-1.5"><KeyRound className="w-3.5 h-3.5" />SSH Key</label>
      {showSaved ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
          <span className="font-mono break-all">{saved === 'set' ? 'A key is saved' : saved}</span>
          <button type="button" className="text-blue-600 hover:underline" disabled={disabled} onClick={() => setReplacing(true)}>Replace</button>
          <button type="button" className="text-red-600 hover:underline" disabled={disabled} onClick={() => onChange({ ...EMPTY_SSH_KEY, clear: true })}>Remove</button>
        </div>
      ) : value.clear ? (
        <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
          The saved key is removed when you save.
          <button type="button" className="text-blue-600 hover:underline" onClick={() => onChange(EMPTY_SSH_KEY)}>Keep it</button>
        </div>
      ) : (
        <>
          <textarea
            className="input font-mono text-xs"
            rows={4}
            value={value.key}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, key: e.target.value, clear: false })}
            placeholder={'-----BEGIN OPENSSH PRIVATE KEY-----\n…'}
            spellCheck={false}
            autoComplete="off"
            aria-label="SSH private key"
          />
          <input
            className="input"
            type="password"
            value={value.passphrase}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, passphrase: e.target.value })}
            placeholder="Passphrase, if the key has one"
            autoComplete="new-password"
            aria-label="SSH key passphrase"
          />
          {saved && (
            <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => { setReplacing(false); onChange(EMPTY_SSH_KEY); }}>
              Keep the saved key
            </button>
          )}
        </>
      )}
      <p className="text-xs text-gray-500 dark:text-slate-400">
        Optional. A private key you already use (Ed25519, RSA or ECDSA), for SSH: backups, exports, bulk commands and the
        terminal. Its public half must be on the device&rsquo;s user (<span className="font-mono">/user ssh-keys import</span>).
        The RouterOS API still logs in with the password.
      </p>
    </div>
  );
}
