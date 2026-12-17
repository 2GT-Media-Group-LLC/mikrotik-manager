import { binarySaveCommand, binarySaveProblem, looksLikeBackup } from '../binaryBackup';

describe('binary backups (#641)', () => {
  it('saves under our own name, quoting the password for RouterOS', () => {
    expect(binarySaveCommand('mtm-binary-0123456789ab', null)).toBe('/system backup save name=mtm-binary-0123456789ab');
    expect(binarySaveCommand('mtm-binary-0123456789ab', 'p"a$s\\w?'))
      .toBe('/system backup save name=mtm-binary-0123456789ab password="p\\"a\\$s\\\\w\\?"');
    expect(() => binarySaveCommand('x; /system reset-configuration', null)).toThrow();
  });

  it('reads the save output', () => {
    expect(binarySaveProblem('Configuration backup saved\r\n')).toBeNull();
    expect(binarySaveProblem('')).toBeNull();
    expect(binarySaveProblem('failure: not enough permissions (9)\r\n')).toBe('failure: not enough permissions (9)');
  });

  it('knows a backup file by its first bytes', () => {
    const head = (n: number) => { const b = Buffer.alloc(16); b.writeUInt32LE(n, 0); return b; };
    expect(looksLikeBackup(head(0xb1a1ac88))).toBe(true);
    expect(looksLikeBackup(head(0x7391a8ef))).toBe(true);
    expect(looksLikeBackup(Buffer.from('<html>not a backup</html>'))).toBe(false);
    expect(looksLikeBackup(Buffer.alloc(3))).toBe(false);
  });
});
