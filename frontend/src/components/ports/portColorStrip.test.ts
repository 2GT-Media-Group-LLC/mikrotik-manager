import { describe, it, expect } from 'vitest';
import { stripPieces } from './portColorStrip';

describe('stripPieces (#590)', () => {
  it('gives an untagged port one dark piece', () => {
    expect(stripPieces([])).toEqual([{ color: 'var(--surface-3)', lit: false }]);
  });
  it('gives each tag its own piece, up to three', () => {
    expect(stripPieces(['#a', '#b', '#c']).map((p) => p.color)).toEqual(['#a', '#b', '#c']);
    expect(stripPieces(['#a']).every((p) => p.lit)).toBe(true);
  });
  it('shows two and a grey piece for more than three', () => {
    const p = stripPieces(['#a', '#b', '#c', '#d', '#e']);
    expect(p.map((x) => x.color)).toEqual(['#a', '#b', '#64748b']);
    expect(p[2].lit).toBe(false);
  });
});

describe('vlanStripTitle (#590)', () => {
  it('says what the port carries', async () => {
    const { vlanStripTitle } = await import('./portColorStrip');
    expect(vlanStripTitle({ native: 1, tagged: [10, 20] }, new Map([[10, 'Mgmt']]))).toBe('Native VLAN 1 · tagged 10 Mgmt, 20');
    expect(vlanStripTitle({ native: null, tagged: [30] })).toBe('Tagged only · tagged 30');
    expect(vlanStripTitle({ native: 20, tagged: [] })).toBe('Native VLAN 20');
    expect(vlanStripTitle(null)).toBe('Not in a VLAN-filtering bridge');
  });
});
