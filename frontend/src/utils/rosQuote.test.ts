import { describe, it, expect } from 'vitest';
import { rosQuote } from './rosQuote';

describe('rosQuote', () => {
  it('quotes a plain value', () => {
    expect(rosQuote('mtm-hub')).toBe('"mtm-hub"');
    expect(rosQuote('')).toBe('""');
  });

  it('escapes what RouterOS would interpret, as the backend does', () => {
    // Same case as backend/src/services/changeGuard/__tests__/scriptRestore.test.ts.
    expect(rosQuote('a "b" $c ?d \\e\nf')).toBe('"a \\"b\\" \\$c \\?d \\\\e\\nf"');
  });

  it('escapes carriage return and tab', () => {
    expect(rosQuote('a\rb\tc')).toBe('"a\\rb\\tc"');
  });

  it('writes other control characters as \\HH, so nothing raw reaches the terminal', () => {
    expect(rosQuote('a\x1b[2Jb')).toBe('"a\\1B[2Jb"');
    expect(rosQuote('\x00\x7f')).toBe('"\\00\\7F"');
  });

  it('escapes a backslash before what follows it, so it cannot end the string', () => {
    expect(rosQuote('x\\"; /system reset-configuration')).toBe('"x\\\\\\"; /system reset-configuration"');
  });

  it('leaves non-ASCII text as it is', () => {
    expect(rosQuote('Café — sitio')).toBe('"Café — sitio"');
  });
});
