import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { reencryptAll, encryptionStatus, encryptedColumns } from '../encryptedData';
import { query } from '../../config/database';
import { decrypt } from '../../utils/crypto';

jest.mock('../../config/database', () => ({ query: jest.fn() }));
// Two known keys: "C:" values are under the current one, "O:" under an older
// one, anything else under none. Encrypting always produces "C:".
jest.mock('../../utils/crypto', () => ({
  ciphertextKeyState: (v: string) => (v.startsWith('C:') ? 'current' : v.startsWith('O:') ? 'old' : 'none'),
  decrypt: (v: string) => v.slice(2),
  encrypt: (v: string) => `C:${v}`,
}));

const mockQuery = query as jest.MockedFunction<typeof query>;

// Outside review P2-29: the sweep must cover every encrypted value, not only
// device and preset passwords.
describe('reencryptAll', () => {
  let dir: string;
  let backupOld: string;
  let backupCurrent: string;

  beforeEach(() => {
    jest.clearAllMocks();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-enc-'));
    backupOld = path.join(dir, 'old.rsc');
    backupCurrent = path.join(dir, 'cur.rsc');
    fs.writeFileSync(backupOld, 'O:backup-body');
    fs.writeFileSync(backupCurrent, 'C:backup-body');

    mockQuery.mockImplementation((async (sql: string, params?: unknown[]) => {
      if (/FROM devices WHERE api_password_encrypted/.test(sql)) return [{ id: 1, value: 'O:pw1' }, { id: 2, value: 'C:pw2' }];
      if (/FROM devices WHERE ssh_password_encrypted/.test(sql)) return [{ id: 1, value: 'garbage' }];
      if (/FROM credential_presets/.test(sql)) return [];
      if (/FROM device_ssh_keys/.test(sql)) return [{ id: 5, value: 'O:private-key' }];
      if (/FROM app_settings/.test(sql)) return params?.[0] === 'oidc_config' ? [{ value: { issuer: 'x', client_secret_encrypted: 'O:oidc' } }] : [];
      if (/FROM backups/.test(sql)) return [{ id: 9, file_path: backupOld }, { id: 10, file_path: backupCurrent }];
      return [];
    }) as never);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('re-encrypts old values everywhere and leaves unreadable ones alone', async () => {
    const r = await reencryptAll();
    expect(r).toEqual({ rewritten: 4, unreadable: 1 });

    const updates = mockQuery.mock.calls.filter((c) => /^UPDATE/.test(String(c[0])));
    expect(updates).toEqual(expect.arrayContaining([
      [expect.stringMatching(/UPDATE devices SET api_password_encrypted/), ['C:pw1', 1]],
      [expect.stringMatching(/UPDATE device_ssh_keys SET private_key_encrypted = \$1 WHERE device_id/), ['C:private-key', 5]],
      [expect.stringMatching(/UPDATE app_settings/), [{ issuer: 'x', client_secret_encrypted: 'C:oidc' }, 'oidc_config']],
    ]));
    // The unreadable SSH password was not overwritten.
    expect(updates.some((c) => /ssh_password_encrypted/.test(String(c[0])))).toBe(false);
    // Backup files: the old one rewritten in place, the current one untouched.
    expect(fs.readFileSync(backupOld, 'utf8')).toBe('C:backup-body');
    expect(fs.readFileSync(backupCurrent, 'utf8')).toBe('C:backup-body');
    expect(fs.existsSync(`${backupOld}.reencrypt`)).toBe(false);
  });

  it('reports which key opens what, by location', async () => {
    const status = await encryptionStatus(true);
    const byName = Object.fromEntries(status.map((l) => [l.location, l]));
    expect(byName['Device API passwords']).toMatchObject({ current: 1, old: 1, unreadable: 0 });
    expect(byName['Device SSH passwords']).toMatchObject({ unreadable: 1 });
    expect(byName['SSO client secret']).toMatchObject({ old: 1 });
    expect(byName['Encrypted backups']).toMatchObject({ current: 1, old: 1 });
    expect(byName['Credential preset API passwords']).toBeUndefined(); // nothing stored there
  });

  // #508 S3: a client secret from the environment is never stored, so key
  // rotation neither counts nor writes it: it moves the stored secret forward.
  it('leaves a client secret from the environment alone', async () => {
    const saved = process.env.OIDC_CLIENT_SECRET;
    process.env.OIDC_CLIENT_SECRET = 'from-env';
    try {
      expect(await reencryptAll()).toEqual({ rewritten: 4, unreadable: 1 });
      const sso = mockQuery.mock.calls.filter((c) => /^UPDATE app_settings/.test(String(c[0])));
      expect(sso).toHaveLength(1);
      const row = (sso[0][1] as unknown[])[0] as { client_secret_encrypted: string };
      expect(row.client_secret_encrypted).toMatch(/^C:/); // now under the current key
      expect(decrypt(row.client_secret_encrypted)).toBe('oidc'); // the stored secret, not the environment's
      expect(JSON.stringify(mockQuery.mock.calls)).not.toContain('from-env');
      const status = await encryptionStatus(false);
      expect(status.find((l) => l.location === 'SSO client secret')).toMatchObject({ current: 0, old: 1, unreadable: 0 });
    } finally {
      if (saved === undefined) delete process.env.OIDC_CLIENT_SECRET; else process.env.OIDC_CLIENT_SECRET = saved;
    }
  });
});

// Outside review S7: alert channel and webhook secrets.
describe('alert channel and webhook secrets', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockImplementation((async (sql: string) => {
      if (/FROM alert_channels/.test(sql)) return [
        { id: 1, type: 'telegram', config: { chat_id: '42', bot_token: 'plain-token' } },
        { id: 2, type: 'email', config: { smtp_host: 'mail', smtp_pass: 'enc:O:old-pass' } },
      ];
      if (/secret AS value FROM webhooks/.test(sql)) return [{ id: 7, value: 'plain-hmac' }, { id: 8, value: 'enc:C:hmac' }];
      if (/FROM webhooks/.test(sql)) return [{ id: 7, secret: 'plain-hmac' }, { id: 8, secret: 'enc:C:hmac' }];
      return [];
    }) as never);
  });
  const updates = () => mockQuery.mock.calls.filter((c) => /^UPDATE/.test(String(c[0])));

  it('seals secrets saved in plaintext, and leaves sealed ones alone', async () => {
    const { sealPlaintextSecrets } = await import('../encryptedData');
    expect(await sealPlaintextSecrets()).toBe(2);
    expect(updates()).toEqual(expect.arrayContaining([
      [expect.stringMatching(/UPDATE alert_channels/), [JSON.stringify({ chat_id: '42', bot_token: 'enc:C:plain-token' }), 1]],
      [expect.stringMatching(/UPDATE webhooks/), ['enc:C:plain-hmac', 7]],
    ]));
    expect(updates()).toHaveLength(2); // channel 2 and webhook 8 were already sealed
  });

  it('moves sealed secrets under an older key to the current one', async () => {
    const r = await reencryptAll();
    expect(r.rewritten).toBeGreaterThanOrEqual(1);
    expect(updates()).toEqual(expect.arrayContaining([
      [expect.stringMatching(/UPDATE alert_channels/), [JSON.stringify({ smtp_host: 'mail', smtp_pass: 'enc:C:old-pass' }), 2]],
    ]));
  });
});

// These two stayed under the old key, while the page said it could be retired.
describe('DNS server passwords and the AI Connections secret', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockImplementation((async (sql: string, params?: unknown[]) => {
      if (/password AS value FROM dns_sources/.test(sql)) return [{ id: 3, value: 'enc:O:dns' }, { id: 4, value: 'enc:C:dns' }, { id: 5, value: 'plain' }];
      if (/FROM app_settings/.test(sql) && params?.[0] === 'ai_connections') return [{ value: { enabled: true, oauth_client_secret_encrypted: 'O:ai' } }];
      return [];
    }) as never);
  });

  it('are counted while an older key opens them', async () => {
    const byName = Object.fromEntries((await encryptionStatus(false)).map((l) => [l.location, l]));
    expect(byName['DNS server passwords']).toMatchObject({ current: 1, old: 1, unreadable: 0 });
    expect(byName['AI Connections client secret']).toMatchObject({ old: 1 });
  });

  it('are moved to the current key', async () => {
    expect(await reencryptAll()).toEqual({ rewritten: 2, unreadable: 0 });
    expect(mockQuery.mock.calls.filter((c) => /^UPDATE/.test(String(c[0])))).toEqual([
      ['UPDATE app_settings SET value = $1, updated_at = NOW() WHERE key = $2', [{ enabled: true, oauth_client_secret_encrypted: 'C:ai' }, 'ai_connections']],
      ['UPDATE dns_sources SET password = $1 WHERE id = $2', ['enc:C:dns', 3]],
    ]);
  });

  // Every column or setting that holds ciphertext has to be on the list: this reads the schema.
  it('covers every *_encrypted column in the schema', () => {
    const schema = fs.readFileSync(path.join(__dirname, '../../db/migrate.ts'), 'utf8');
    const named = new Set([...schema.matchAll(/^\s*(?:ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS )?(\w+_encrypted)\s+TEXT/gm)].map((m) => m[1]));
    const covered = new Set(encryptedColumns().map((c) => c.column));
    expect(named.size).toBeGreaterThan(5);
    expect([...named].filter((c) => !covered.has(c))).toEqual([]);
  });
});
