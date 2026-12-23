import { describe, expect, it } from 'vitest';
import { networksOnBand, ssidSwaps } from './siteWifi';

describe('Site Wi-Fi on the radio itself (#705)', () => {
  it('names the radios whose SSID applying changes, and only those', () => {
    const row = (state: 'ok' | 'update' | 'blocked', from: string, to: string) => ({ radio: 'wlan1', action: 'take' as const, from, to, state });
    expect(ssidSwaps([
      { name: 'ap1', primary: [row('update', 'MikroTik-AAAA', 'Office')] },
      { name: 'ap2', primary: [row('ok', 'Office', 'Office'), row('blocked', 'x', 'Office'), row('update', 'Office', 'Office')] },
      { name: 'ap3' },
    ])).toEqual(['ap1, wlan1: MikroTik-AAAA → Office']);
  });
  it('offers a band only the networks on it', () => {
    const nets = [{ id: 1, band: 'both' }, { id: 2, band: '2ghz' }, { id: 3, band: '5ghz' }];
    expect(networksOnBand(nets, '2ghz').map((n) => n.id)).toEqual([1, 2]);
    expect(networksOnBand(nets, '5ghz').map((n) => n.id)).toEqual([1, 3]);
  });
});
