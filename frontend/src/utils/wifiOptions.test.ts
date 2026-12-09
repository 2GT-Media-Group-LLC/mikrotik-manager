import { describe, expect, it } from 'vitest';
import { authTypeChoices, bandChoices, configured, installationChoices, modeChoices, widthChoices, wifiPackageOf, TX_POWER_MODES } from './wifiOptions';

const AP4_2G = '2ghz-g:20mhz,2ghz-n:20mhz,20/40mhz,2ghz-ax:20mhz,20/40mhz';
const AP4_5G = '5ghz-a:20mhz,5ghz-n:20mhz,20/40mhz,5ghz-ac:20mhz,20/40mhz,20/40/80mhz,20/40/80/160mhz,5ghz-ax:20mhz,20/40mhz,20/40/80mhz,20/40/80/160mhz';
const CAP_5G = '5ghz-a:20mhz,5ghz-n:20mhz,20/40mhz,5ghz-ac:20mhz,20/40mhz,20/40/80mhz,5ghz-ax:20mhz,20/40mhz,20/40/80mhz';
const values = (c: { value: string }[]) => c.map((x) => x.value);

describe('wifiOptions', () => {
  it('tells the package by the settings a row carries, not only its name', () => {
    expect(wifiPackageOf({ name: 'lan-ap', 'configuration.ssid': 'x' })).toBe('wifi');
    expect(wifiPackageOf({ name: 'office', 'security-profile': 'default' })).toBe('wireless');
    expect(wifiPackageOf({ name: 'wlan1' })).toBe('wireless');
  });

  it('reads the configured setting, not the live one', () => {
    expect(configured({ 'channel.width': '20mhz', 'channel-width': '40mhz' }, 'wifi', 'width')).toBe('20mhz');
    expect(configured({ 'channel-width': '40mhz' }, 'wifi', 'width')).toBe('');
    expect(configured({ 'channel-width': '20/40mhz-XX' }, 'wireless', 'width')).toBe('20/40mhz-XX');
  });

  it('wifi bands: only real values, only what the radio does; 5 GHz Wi-Fi 4 is 5ghz-an', () => {
    const five = values(bandChoices('wifi', '5ghz-ax', AP4_5G));
    expect(five).toEqual(['5ghz-ax', '5ghz-ac', '5ghz-an', '5ghz-a']);
    expect(values(bandChoices('wifi', '', AP4_2G))).toEqual(['', '2ghz-ax', '2ghz-n', '2ghz-g']);
    expect(values(bandChoices('wifi', '', undefined))).not.toContain('2ghz-b');
    expect(values(bandChoices('wifi', '', undefined))).not.toContain('5ghz-n');
  });

  it('legacy bands stay on the band the card is on', () => {
    const v = values(bandChoices('wireless', '2ghz-b/g/n'));
    expect(v.every((b) => b.startsWith('2ghz'))).toBe(true);
    expect(v).toContain('2ghz-onlyg');
  });

  it('a value not in the list is kept and shown as set, never replaced by another', () => {
    expect(bandChoices('wifi', '2ghz-weird')[0]).toEqual({ value: '2ghz-weird', label: '2ghz-weird (as set now)' });
  });

  it('widths: no bare 40/80/160, by band, and only what the radio lists', () => {
    expect(values(widthChoices('wifi', '2ghz-ax', '', AP4_2G))).toEqual(['', '20mhz', '20/40mhz', '20/40mhz-Ce', '20/40mhz-eC']);
    expect(values(widthChoices('wifi', '5ghz-ax', '20/40/80mhz', CAP_5G))).not.toContain('20/40/80/160mhz');
    expect(values(widthChoices('wifi', '5ghz-ax', '', AP4_5G))).toContain('20/40/80/160mhz');
    for (const w of ['40mhz', '80mhz', '160mhz', '80+80mhz']) {
      expect(values(widthChoices('wifi', '5ghz-ax', ''))).not.toContain(w);
      expect(values(widthChoices('wireless', '5ghz-a/n/ac', '20mhz'))).not.toContain(w);
    }
    expect(values(widthChoices('wireless', '2ghz-b/g/n', '20mhz'))).not.toContain('20/40/80mhz-XXXX');
  });

  it('modes, power modes and installation as each package has them', () => {
    expect(values(modeChoices('wifi', 'ap'))).not.toContain('mesh-point');
    expect(values(TX_POWER_MODES)).toContain('all-rates-fixed');
    expect(values(TX_POWER_MODES)).not.toContain('all-rates-once');
    expect(values(installationChoices('wifi'))).toEqual(['indoor', 'outdoor']);
    expect(values(installationChoices('wireless'))).toContain('any');
  });

  it('EAP only when the SSID already has it; legacy has no WPA3', () => {
    expect(authTypeChoices('wifi', ['wpa2-psk'])).toEqual(['wpa-psk', 'wpa2-psk', 'wpa3-psk']);
    expect(authTypeChoices('wifi', ['wpa2-eap'])).toContain('wpa2-eap');
    expect(authTypeChoices('wireless', [])).toEqual(['wpa-psk', 'wpa2-psk']);
  });
});
