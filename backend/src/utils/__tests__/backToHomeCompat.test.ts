import { backToHomeIncompatibility } from '../backToHomeCompat';

describe('backToHomeIncompatibility', () => {
  it('accepts supported architectures on a new enough RouterOS', () => {
    expect(backToHomeIncompatibility('RB5009', 'arm', '7.12')).toBeNull();
    expect(backToHomeIncompatibility('CCR2004', 'arm64', '7.25.2')).toBeNull();
    expect(backToHomeIncompatibility('CCR1009', 'tile', '7.23.3')).toBeNull();
    expect(backToHomeIncompatibility(null, 'ARM64', '7.16')).toBeNull(); // case-insensitive
  });

  it('refuses an unsupported board architecture, naming the model and chip, and says a firmware update won’t help', () => {
    const msg = backToHomeIncompatibility('RB951G-2HnD', 'mipsbe', '7.25.2');
    expect(msg).toMatch(/RB951G-2HnD/);
    expect(msg).toMatch(/mipsbe/);
    expect(msg).toMatch(/no firmware update/i);
    expect(backToHomeIncompatibility(null, 'mmips', '7.25.2')).toMatch(/ARM, ARM64 or TILE/);
  });

  it('refuses RouterOS older than 7.12, even on supported hardware, and says upgrading would fix it', () => {
    expect(backToHomeIncompatibility('RB5009', 'arm', '7.11.3')).toMatch(/upgrading RouterOS/i);
    expect(backToHomeIncompatibility(null, 'arm64', '6.49.10')).toMatch(/7\.12/);
  });

  it('lets an unknown architecture or version through rather than guess', () => {
    expect(backToHomeIncompatibility(null, null, null)).toBeNull();
    expect(backToHomeIncompatibility(undefined, undefined, undefined)).toBeNull();
    expect(backToHomeIncompatibility('', '', '')).toBeNull();
  });
});
