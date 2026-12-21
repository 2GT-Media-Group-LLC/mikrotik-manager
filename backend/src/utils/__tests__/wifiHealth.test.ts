import { wifiFindings, withoutWpa1, channelMhz, type WifiSnapshot } from '../wifiHealth';
import { fixFor, wifiFixSettings, noFixReason } from '../configHealthFixes';

type Row = Record<string, string>;

/** Shaped like Rich's cAP ax APs on 2026-12-19, before the fixes. */
function capAx(over: Partial<WifiSnapshot> = {}, rows: Row[] = []): WifiSnapshot {
  return {
    interfaces: [
      { name: 'wifi1', master: 'true', 'configuration.ssid': 'home', 'security.authentication-types': 'wpa2-psk', 'security.ft': 'true', 'security.ft-over-ds': 'true', 'channel.band': '5ghz-ax', disabled: 'false' },
      { name: 'wifi2', master: 'true', 'configuration.ssid': 'home', 'security.authentication-types': 'wpa2-psk', 'security.ft': 'true', 'channel.band': '2ghz-ax', disabled: 'false' },
      { name: 'wifi4', master: 'false', 'master-interface': 'wifi2', 'configuration.ssid': 'IoT', 'security.authentication-types': 'wpa-psk,wpa2-psk', disabled: 'false' },
      ...rows,
    ],
    monitors: { wifi1: { state: 'running', channel: '5885/ax/eeeC', 'registered-peers': '0' }, wifi2: { state: 'running', channel: '2462/ax', 'registered-peers': '17' } },
    capsman: false,
    ...over,
  };
}
const rules = (w: WifiSnapshot) => wifiFindings(w).map((f) => `${f.rule}:${f.objects[0]}`);

describe('Config Health Wi-Fi checks', () => {
  it('finds what kept the plugs and 5 GHz clients off on 2026-12-19', () => {
    expect(rules(capAx()).sort()).toEqual([
      'wifi-ft-no-controller:wifi1', 'wifi-ft-no-controller:wifi2', 'wifi-unii4-channel:wifi1', 'wifi-wpa1-no-tkip:wifi4',
    ]);
  });

  it('nothing on a device without the wifi package', () => {
    expect(wifiFindings(null)).toEqual([]);
    expect(wifiFindings(undefined)).toEqual([]);
  });

  it('fast roaming is fine under CAPsMAN, where it works', () => {
    expect(rules(capAx({ capsman: true })).filter((r) => r.startsWith('wifi-ft'))).toEqual([]);
  });

  it('skips disabled SSIDs and CAPsMAN-provisioned ones (no local SSID)', () => {
    const w = capAx();
    w.interfaces[2].disabled = 'true';
    w.interfaces[0]['configuration.ssid'] = '';
    expect(rules(w).sort()).toEqual(['wifi-ft-no-controller:wifi2']);
  });

  it('WPA with TKIP is a choice: an info note, no button', () => {
    const w = capAx();
    w.interfaces[2]['security.encryption'] = 'ccmp,tkip';
    const f = wifiFindings(w).find((x) => x.objects[0] === 'wifi4')!;
    expect(f).toMatchObject({ rule: 'wifi-wpa1-tkip', severity: 'info' });
    expect(fixFor(f.rule, f.objects)).toBeNull();
    expect(noFixReason(f.rule)).toMatch(/only you know/);
  });

  it('the WPA fix keeps the rest, or WPA2 when WPA was all there was', () => {
    expect(withoutWpa1(['wpa-psk', 'wpa2-psk'])).toEqual(['wpa2-psk']);
    expect(withoutWpa1(['wpa-psk'])).toEqual(['wpa2-psk']);
    expect(withoutWpa1(['wpa-eap'])).toEqual(['wpa2-eap']);
    const f = wifiFindings(capAx()).find((x) => x.rule === 'wifi-wpa1-no-tkip')!;
    expect(f.objects).toEqual(['wifi4', 'IoT', 'wpa2-psk']);
    expect(fixFor(f.rule, f.objects)).toEqual({
      summary: 'Offer wpa2-psk only on wifi4 (IoT)',
      command: '/interface/wifi set wifi4 security.authentication-types=wpa2-psk',
    });
  });

  it('5.9 GHz: a channel the radio chose gets a button, a list set by hand doesn\u2019t', () => {
    const f = wifiFindings(capAx()).find((x) => x.rule === 'wifi-unii4-channel')!;
    expect(f.detail).toMatch(/0 clients on 5 GHz/);
    expect(wifiFixSettings(f.rule, f.objects)).toEqual({ iface: 'wifi1', set: { 'channel.frequency': '5180-5825' } });
    const w = capAx();
    w.interfaces[0]['channel.frequency'] = '5745-5885';
    const pinned = wifiFindings(w).find((x) => x.objects[0] === 'wifi1' && x.rule.startsWith('wifi-unii4'))!;
    expect(pinned.rule).toBe('wifi-unii4-pinned');
    expect(fixFor(pinned.rule, pinned.objects)).toBeNull();
    expect(pinned.remediation).toMatch(/5745-5885/);
  });

  it('5 GHz below 5.9 GHz, or no monitor answer, is fine', () => {
    expect(rules(capAx({ monitors: { wifi1: { channel: '5180/ax/Ceee' } } })).some((r) => r.startsWith('wifi-unii4'))).toBe(false);
    expect(rules(capAx({ monitors: {} })).some((r) => r.startsWith('wifi-unii4'))).toBe(false);
    expect(channelMhz('5885/ax/eeeC')).toBe(5885);
    expect(channelMhz(undefined)).toBeNull();
  });

  it('the fast roaming fix turns ft and ft-over-ds off', () => {
    const f = wifiFindings(capAx()).find((x) => x.rule === 'wifi-ft-no-controller' && x.objects[0] === 'wifi1')!;
    expect(fixFor(f.rule, f.objects)).toEqual({
      summary: 'Turn off fast roaming (802.11r) on wifi1 (home)',
      command: '/interface/wifi set wifi1 security.ft=no security.ft-over-ds=no',
    });
  });

  it('fixes refuse odd names and authentication types', () => {
    expect(wifiFixSettings('wifi-ft-no-controller', ['wifi1; /system reset'])).toBeNull();
    expect(wifiFixSettings('wifi-wpa1-no-tkip', ['wifi4', 'IoT', 'wpa-psk'])).toBeNull();
    expect(wifiFixSettings('wifi-wpa1-no-tkip', ['wifi4', 'IoT', ''])).toBeNull();
    expect(wifiFixSettings('stp-disabled', ['bridge'])).toBeNull();
  });

  it('each finding is tracked per interface', () => {
    const fps = wifiFindings(capAx()).map((f) => f.fingerprint);
    expect(new Set(fps).size).toBe(fps.length);
  });
});
