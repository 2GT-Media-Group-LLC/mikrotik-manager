import { describe, expect, it } from 'vitest';
import { frontPanelFor, panelScale, placeOnPanel } from './frontPanels';

interface P { name: string; default_name?: string; sfp_present?: boolean; running?: boolean; link_rate?: string }
const named = (prefix: string, n: number): P[] => Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i + 1}` }));
const cage = (n: number, lanes = named(`qsfpplus${n}-`, 4)) => ({ key: `qsfpplus${n}`, lanes });
const crs328 = () => [...named('combo', 4), ...named('sfp-sfpplus', 4), ...named('sfp', 20)];
/** Each model's ports, as RouterOS names them. */
const DEVICES: Record<string, [P[], ReturnType<typeof cage>[]]> = {
  'CRS328-4C-20S-4S+': [crs328(), []],
  'CRS326-24S+2Q+': [[...named('ether', 1), ...named('sfp-sfpplus', 24)], [cage(1), cage(2)]],
  'CRS317-1G-16S+': [[...named('ether', 1), ...named('sfp-sfpplus', 16)], []],
  'CRS310-1G-5S-4S+': [[...named('ether', 1), ...named('sfp', 5), ...named('sfp-sfpplus', 4)], []],
};
const models = Object.keys(DEVICES);

describe('front panels to scale', () => {
  it.each(models)('%s has a socket for every port', (model) => {
    expect(placeOnPanel(frontPanelFor(model), ...DEVICES[model])).not.toBeNull();
  });
  it.each(models)('%s keeps its sockets on the panel and apart', (model) => {
    const { sockets, width, height } = frontPanelFor(model)!;
    for (const s of sockets) {
      expect(s.x > 0 && s.y > 0 && s.x + s.w < width && s.y + s.h < height, s.key).toBe(true);
      const over = sockets.filter((o) => o !== s && o.x < s.x + s.w && s.x < o.x + o.w && o.y < s.y + s.h && s.y < o.y + o.h);
      expect(over.map((o) => o.key), s.key).toEqual([]);
    }
  });
  it('finds a model with its case ending, and none it has no drawing of', () => {
    expect(frontPanelFor('CRS328-4C-20S-4S+RM')).toBe(frontPanelFor('crs328-4c-20s-4s+'));
    expect(frontPanelFor('CRS310-1G-5S-4S+IN')).toBeDefined();
    expect(frontPanelFor('CRS328-24P-4S+')).toBeUndefined();
    expect(frontPanelFor(null)).toBeUndefined();
  });
  it('fits the page without making ports too small or too big', () => {
    expect(panelScale(1000, 443)).toBeCloseTo(2.257, 2);
    expect(panelScale(320, 443)).toBe(1.7);
    expect(panelScale(1600, 200)).toBe(3.4);
  });
});

describe('speed lights', () => {
  const speedLed = (model: string, key: string) => frontPanelFor(model)!.sockets.find((s) => s.key === key)!.leds!.map((l) => l.speed);
  it('has a second light for the full speed of the cage, where the unit has one', () => {
    expect(speedLed('CRS310-1G-5S-4S+', 'sfp1')).toEqual([undefined, '1G']);
    expect(speedLed('CRS310-1G-5S-4S+', 'sfp-sfpplus1')).toEqual([undefined, '10G']);
    expect(speedLed('CRS317-1G-16S+', 'sfp-sfpplus9')).toEqual([undefined, '10G']);
    expect(speedLed('CRS328-4C-20S-4S+', 'sfp1')).toEqual([undefined]);
    expect(speedLed('CRS328-4C-20S-4S+', 'sfp-sfpplus4')).toEqual([undefined, '10G']);
  });
});

describe('placeOnPanel', () => {
  const shape = frontPanelFor('CRS328-4C-20S-4S+RM');
  it('shows a combo port on the socket in use', () => {
    const unused = (sfp_present: boolean) => {
      const placed = placeOnPanel(shape, crs328().map((p) => (p.name === 'combo1' ? { ...p, sfp_present } : p)), [])!;
      return ['combo1-sfp', 'combo1-copper'].map((k) => placed.get(k)![0].unused);
    };
    expect(unused(false)).toEqual([true, false]);
    expect(unused(true)).toEqual([false, true]);
  });
  it('places a renamed port by its factory name', () => {
    const ports = crs328().map((p) => (p.name === 'sfp1' ? { name: 'uplink', default_name: 'sfp1' } : p));
    expect(placeOnPanel(shape, ports, [])!.get('sfp1')![0].port.name).toBe('uplink');
  });
  it('gives a cage one port, or its lanes once it is broken out', () => {
    const [ports] = DEVICES['CRS326-24S+2Q+'];
    const split = cage(2, named('qsfpplus2-', 4).map((p) => ({ ...p, running: true, link_rate: '10Gbps' })));
    const placed = placeOnPanel(frontPanelFor('CRS326-24S+2Q+RM'), ports, [cage(1), split])!;
    expect([placed.get('qsfpplus1')!.length, placed.get('qsfpplus2')!.length]).toEqual([1, 4]);
  });
  it('leaves the ports to the usual faceplate when they do not match the panel', () => {
    expect(placeOnPanel(undefined, crs328(), [])).toBeNull();
    expect(placeOnPanel(shape, crs328().slice(1), [])).toBeNull();
    expect(placeOnPanel(shape, [...crs328(), ...named('ether', 1)], [])).toBeNull();
  });
});
