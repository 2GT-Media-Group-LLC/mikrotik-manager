import { describe, it, expect } from 'vitest';
import { parseSupout, decodeSectionBytes, encodeSupoutForTest } from './supout';

describe('supout.rif decoding (#483)', () => {
  it('reads back sections written the way RouterOS writes them', async () => {
    const text = await encodeSupoutForTest([
      { name: 'system resource', text: 'uptime: 1d2h\nversion: 7.25.2 (stable)\n' },
      { name: 'interface', text: 'Flags: R - RUNNING\n 0  R  ether1  ether  1500\n'.repeat(50) },
    ]);
    const file = await parseSupout(text);
    expect(file.errors).toEqual([]);
    expect(file.sections.map((s) => s.name)).toEqual(['system resource', 'interface']);
    expect(file.sections[0].text).toBe('uptime: 1d2h\nversion: 7.25.2 (stable)\n');
    expect(file.sections[1].text.split('\n')).toHaveLength(101);
    expect(file.sections[1].bytes).toBe(file.sections[1].text.length);
  });

  it('takes LF as well as CRLF line ends', async () => {
    const text = (await encodeSupoutForTest([{ name: 'log', text: 'a\nb\n' }])).replace(/\r\n/g, '\n');
    expect((await parseSupout(text)).sections[0].text).toBe('a\nb\n');
  });

  it('decodes four characters to three bytes, last character first', () => {
    // 'BAAA' -> o = 1 -> bytes 1, 0, 0
    expect([...decodeSectionBytes('BAAA')]).toEqual([1, 0, 0]);
    expect([...decodeSectionBytes('AAAB')]).toEqual([0, 0, 4]);
    // Trailing '=' pads bytes that aren't data: they're dropped.
    expect([...decodeSectionBytes('BA==')]).toEqual([1]);
    expect([...decodeSectionBytes('BAA=')]).toEqual([1, 0]);
  });

  it('keeps going past a damaged section', async () => {
    const good = await encodeSupoutForTest([{ name: 'one', text: 'first' }, { name: 'two', text: 'second' }]);
    const lines = good.split('\r\n');
    // Damage the first section's data.
    lines[1] = 'Zm9vYmFy' + lines[1].slice(8);
    const file = await parseSupout(lines.join('\r\n'));
    expect(file.sections.map((s) => s.name)).toEqual(['two']);
    expect(file.errors).toHaveLength(1);
    expect(file.errors[0]).toMatch(/^Section 1:/);
  });

  it('says so when the file is something else', async () => {
    const file = await parseSupout('/ip address\nadd address=10.0.0.1/24 interface=ether1\n');
    expect(file.sections).toEqual([]);
    expect(file.errors[0]).toMatch(/not a RouterOS support file/);
  });
});
