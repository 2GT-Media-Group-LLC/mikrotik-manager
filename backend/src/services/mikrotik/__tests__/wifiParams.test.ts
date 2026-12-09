import { translateToWifiParams, wifiInterfaceChange, legacyInterfaceChange, countryFor, radioRefuses } from '../wifiParams';

describe('translateToWifiParams (C6)', () => {
  it('maps regulatory and power fields instead of dropping them', () => {
    expect(translateToWifiParams({ country: 'United States', 'tx-power': '17', 'antenna-gain': '3', installation: 'indoor' }))
      .toEqual({
        'configuration.country': 'United States',
        'configuration.tx-power': '17',
        'configuration.antenna-gain': '3',
        'configuration.installation': 'indoor',
      });
  });

  it('maps legacy ciphers and management protection', () => {
    expect(translateToWifiParams({ 'unicast-ciphers': 'aes-ccm,tkip', 'group-ciphers': 'aes-ccm', 'management-protection': 'allowed' }))
      .toEqual({ 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'ccmp', 'security.management-protection': 'allowed' });
  });

  it('refuses what has no wifi-package equivalent', () => {
    expect(() => translateToWifiParams({ 'tx-power-mode': 'all-rates-fixed' })).toThrow(/tx-power-mode/);
    expect(() => translateToWifiParams({ 'unicast-ciphers': 'wep' })).toThrow(/wep/);
    expect(translateToWifiParams({ 'tx-power-mode': 'default' })).toEqual({});
  });

  it('sends one passphrase when both WPA keys are given', () => {
    expect(translateToWifiParams({ 'wpa-pre-shared-key': 'x', 'wpa2-pre-shared-key': 'y' })).toEqual({ 'security.passphrase': 'y' });
    expect(translateToWifiParams({ 'wpa-pre-shared-key': 'x' })).toEqual({ 'security.passphrase': 'x' });
  });

  it('leaves mode off a virtual AP', () => {
    expect(translateToWifiParams({ mode: 'ap', 'master-interface': 'wifi1', ssid: 'g' }))
      .toEqual({ 'master-interface': 'wifi1', 'configuration.ssid': 'g' });
  });

  it('refuses keys that are not RouterOS properties', () => {
    expect(() => translateToWifiParams({ __proto__x: 'y' } as Record<string, string>)).toThrow(/wireless setting/);
    expect(() => translateToWifiParams(JSON.parse('{"__proto__":"y"}'))).toThrow(/wireless setting/);
  });
});

describe('interface changes, per package (wifi audit 2026-12-08)', () => {
  it('wifi: a cleared or "auto" frequency, or an empty width, is unset, not sent', () => {
    expect(wifiInterfaceChange({ frequency: 'auto', 'channel-width': '', ssid: 'x' }, false))
      .toEqual({ set: { 'configuration.ssid': 'x' }, unset: ['channel.frequency', 'channel.width'] });
  });

  it('wifi: a virtual SSID gets no band, frequency or width (RouterOS ignores them there)', () => {
    expect(wifiInterfaceChange({ band: '5ghz-ax', frequency: '5180', 'channel-width': '20mhz', ssid: 'IoT' }, true))
      .toEqual({ set: { 'configuration.ssid': 'IoT' }, unset: [] });
  });

  it('wifi: the country as the package spells it, and no "any" installation', () => {
    expect(wifiInterfaceChange({ country: 'united states' }, false).set).toEqual({ 'configuration.country': 'United States' });
    expect(() => wifiInterfaceChange({ installation: 'any' }, false)).toThrow(/indoor or outdoor/);
  });

  it('legacy: lower-case country, a cleared frequency is auto, virtual SSIDs keep off radio settings', () => {
    expect(legacyInterfaceChange({ country: 'United States', frequency: '' }, false)).toEqual({ country: 'united states', frequency: 'auto' });
    expect(legacyInterfaceChange({ band: '2ghz-b/g/n', ssid: 'a' }, true)).toEqual({ ssid: 'a' });
    expect(countryFor('wifi', 'new zealand')).toBe('New Zealand');
  });
});

describe('radioRefuses (AP4, 2026-12-08)', () => {
  const AP4_2G = '2ghz-g:20mhz,2ghz-n:20mhz,20/40mhz,2ghz-ax:20mhz,20/40mhz';
  const AP4_5G = '5ghz-a:20mhz,5ghz-n:20mhz,20/40mhz,5ghz-ac:20mhz,20/40mhz,20/40/80mhz,20/40/80/160mhz,5ghz-ax:20mhz,20/40mhz,20/40/80mhz,20/40/80/160mhz';
  it('refuses 80 MHz on a 2.4 GHz radio, which left it with no channels', () => {
    expect(radioRefuses(AP4_2G, '2ghz-ax', '20/40/80mhz')).toMatch(/can't use 20\/40\/80mhz on 2ghz-ax: it can do 20mhz, 20\/40mhz/);
    expect(radioRefuses(AP4_2G, '2ghz-ax', '20/40mhz-Ce')).toBeNull();
    expect(radioRefuses(AP4_2G, '2ghz-g', '20/40mhz')).toMatch(/can't use/);
  });
  it("checks the band, maps 5ghz-n to 5ghz-an, and lets through what it can't read", () => {
    expect(radioRefuses(AP4_5G, '5ghz-an', '20/40mhz')).toBeNull();
    expect(radioRefuses(AP4_5G, '5ghz-ax', '20/40/80/160mhz')).toBeNull();
    expect(radioRefuses(AP4_5G, '2ghz-ax', undefined)).toMatch(/can't do 2ghz-ax/);
    expect(radioRefuses('', '2ghz-ax', '20/40/80mhz')).toBeNull();
  });
});
