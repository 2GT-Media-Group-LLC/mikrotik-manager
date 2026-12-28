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

describe('speed strip', () => {
  it('lights a linked port in its speed color, and leaves the others dark', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { PortColorContext, PortColorStrip } = await import('./portColorStrip');
    const { speedBand } = await import('../../utils/portSpeedColors');
    const ten = { running: true, link_rate: '10Gbps' };
    const strip = (link: { running: boolean; link_rate?: string }) => renderToStaticMarkup(createElement(PortColorContext.Provider, {
      value: { mode: 'speed', tagsByPort: {}, vlansByPort: {}, vlanNames: new Map() },
    }, createElement(PortColorStrip, { port: 'sfp-sfpplus1', link, width: 40 })));
    expect(strip(ten)).toContain('Linked at 10Gbps');
    expect(strip(ten)).toContain(speedBand(ten)!.color);
    expect(strip({ running: false })).toContain('No link');
    expect(strip({ running: false })).toContain('var(--surface-3)');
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
    }, createElement(PortColorStrip, { port, link: {}, width: 40 })));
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
    }, createElement(PortColorStrip, { port: 'ether1', link: {}, width: 40 })));
    expect(html).toContain('#123456');
  });
});

describe('the VLAN 802.1X put a port in (#656)', () => {
  const render = async (mode: 'vlans' | 'dot1x', v: import('../../utils/portVlanColors').PortVlans) => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { PortColorContext, PortColorStrip } = await import('./portColorStrip');
    return renderToStaticMarkup(createElement(PortColorContext.Provider, {
      value: { mode, tagsByPort: {}, vlansByPort: { ether2: v }, vlanNames: new Map([[30, 'Staff']]), dot1xPorts: new Set(['ether2']) },
    }, createElement(PortColorStrip, { port: 'ether2', link: {}, width: 40 })));
  };

  it('says where 802.1X put the device, and when that is the PVID', async () => {
    const { vlanStripTitle } = await import('./portColorStrip');
    expect(vlanStripTitle({ native: 20, tagged: [], dot1x: { vlan: 30, source: 'radius' } }, new Map([[30, 'Staff']])))
      .toBe('802.1X put the device in VLAN 30 Staff: from RADIUS · Native VLAN 20');
    expect(vlanStripTitle({ native: 20, tagged: [], dot1x: { vlan: 20, source: 'reject' } }))
      .toBe('802.1X put the device in VLAN 20 (the port’s PVID): its reject VLAN, RADIUS refused the device · Native VLAN 20');
  });

  it('splits the strip when the VLAN isn\'t the native one, and not when it is', async () => {
    const { vlanColor } = await import('../../utils/portVlanColors');
    const moved = await render('vlans', { native: 20, tagged: [], dot1x: { vlan: 30, source: 'radius' } });
    expect(moved).toContain('data-dot1x-vlan="30"');
    expect(moved).toContain(vlanColor(30));
    expect(moved).toContain(vlanColor(20));
    const same = await render('vlans', { native: 20, tagged: [], dot1x: { vlan: 20, source: 'guest' } });
    expect(same).not.toContain('data-dot1x-vlan');
    expect(same).toContain('its guest VLAN');
  });

  it('names the VLAN in the 802.1X colors too', async () => {
    expect(await render('dot1x', { native: 20, tagged: [], dot1x: { vlan: 30, source: 'radius' } }))
      .toContain('802.1X authenticates this port · 802.1X put the device in VLAN 30 Staff: from RADIUS');
  });
});
