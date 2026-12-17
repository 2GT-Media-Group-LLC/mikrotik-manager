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

describe('bridge and 802.1X strips (#631)', () => {
  it('gives a bridge the same color wherever it is', async () => {
    const { bridgeColor } = await import('./portColorStrip');
    expect(bridgeColor('bridge')).toBe(bridgeColor('bridge'));
    expect(bridgeColor('bridge')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('lights a port in a bridge, or one 802.1X runs on, and says so', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { PortColorContext, PortColorStrip, DOT1X_COLOR, bridgeColor } = await import('./portColorStrip');
    const strip = (mode: 'bridges' | 'dot1x', port: string) => renderToStaticMarkup(createElement(PortColorContext.Provider, {
      value: { mode, tagsByPort: {}, vlansByPort: {}, vlanNames: new Map(), bridgesByPort: { ether1: 'bridge', ether2: null }, dot1xPorts: new Set(['ether1']) },
    }, createElement(PortColorStrip, { port, width: 40 })));
    expect(strip('bridges', 'ether1')).toContain('Bridge bridge');
    expect(strip('bridges', 'ether1')).toContain(bridgeColor('bridge'));
    expect(strip('bridges', 'ether2')).toContain('Not in a bridge');
    expect(strip('dot1x', 'ether1')).toContain('802.1X authenticates this port');
    expect(strip('dot1x', 'ether1')).toContain(DOT1X_COLOR);
    expect(strip('dot1x', 'ether2')).toContain('No 802.1X on this port');
  });
  it('uses the color picked for a bridge name (#642)', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { PortColorContext, PortColorStrip, bridgeColor, defaultBridgeColor } = await import('./portColorStrip');
    const picked = new Map([['bridge', '#123456']]);
    expect(bridgeColor('bridge', picked)).toBe('#123456');
    expect(bridgeColor('br2', picked)).toBe(defaultBridgeColor('br2'));
    const html = renderToStaticMarkup(createElement(PortColorContext.Provider, {
      value: { mode: 'bridges', tagsByPort: {}, vlansByPort: {}, vlanNames: new Map(), bridgesByPort: { ether1: 'bridge' }, bridgeColors: picked },
    }, createElement(PortColorStrip, { port: 'ether1', width: 40 })));
    expect(html).toContain('#123456');
  });
});
