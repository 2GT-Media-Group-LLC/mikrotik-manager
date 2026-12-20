import { describe, expect, it } from 'vitest';
import { clockOffsetText } from './clockOffset';

describe('clock offset text (#671)', () => {
  it('says how far and which way', () => {
    expect(clockOffsetText(-180)).toBe('3 min behind');
    expect(clockOffsetText(5 * 3600)).toBe('5 h ahead');
    expect(clockOffsetText(-3 * 86_400)).toBe('3 days behind');
    expect(clockOffsetText(-56 * 365.25 * 86_400)).toBe('56 years behind');
  });
});
