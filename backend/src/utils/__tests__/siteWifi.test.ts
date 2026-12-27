import { planSiteWifi as planFor, parseSiteWifiNetwork, parseSiteWifiRadioSettings, siteWifiAuthTypes, widthValue, siteWifiTag, parseSiteWifiTag, SITE_WIFI_WRITE_COMMANDS, type SiteWifiLive, type SiteWifiNetwork, type SiteWifiRadioSettings, NO_RADIO_SETTINGS, ssidRegexp, siteWifiRoamTag, maxFrequency } from '../siteWifi';

/** This install's mark, and another MikroMan's on the same APs. */
const I = 'a1b2c3d4';
const OTHER = 'ffee0011';
const planSiteWifi = (networks: SiteWifiNetwork[], live: SiteWifiLive, radio?: Partial<SiteWifiRadioSettings>, apIndex = 0) =>
  planFor(networks, live, I, { ...NO_RADIO_SETTINGS, ...radio }, apIndex);

type Row = Record<string, string>;

/** Shaped like the wAP ax it was designed on: VLAN filtering on, trunks ether1 and ether2. */
function ap(over: Partial<SiteWifiLive> = {}): SiteWifiLive {
  const w = (name: string, master: string | null, ssid: string, extra: Row = {}): Row => ({
    '.id': `*${name}`, name, ...(master ? { 'master-interface': master } : { 'configuration.mode': 'ap' }),
    'configuration.ssid': ssid, 'security.passphrase': 'Secret123', 'security.authentication-types': 'wpa-psk,wpa2-psk', disabled: 'false', ...extra,
  });
  return {
    pkg: 'wifi', qcomAc: false,
    interfaces: [w('wifi1', null, 'home', { 'channel.band': '2ghz-ax' }), w('wifi2', null, 'home', { 'channel.band': '5ghz-ax' }),
      w('wifi5', 'wifi1', 'IoT'), w('wifi7', 'wifi2', 'IoT')],
    radios: [{ interface: 'wifi1', bands: '2ghz-g:20mhz,2ghz-ax:20mhz', 'max-interfaces': '9' }, { interface: 'wifi2', bands: '5ghz-a:20mhz,5ghz-ax:20mhz', 'max-interfaces': '9' }],
    capsmanOwned: [],
    bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'true' }],
    bridgePorts: [
      { '.id': '*P1', interface: 'ether1', bridge: 'bridge', pvid: '1' }, { '.id': '*P2', interface: 'ether2', bridge: 'bridge', pvid: '1' },
      { '.id': '*P3', interface: 'wifi1', bridge: 'bridge', pvid: '1212' }, { '.id': '*P4', interface: 'wifi2', bridge: 'bridge', pvid: '1212' },
      { '.id': '*P5', interface: 'wifi5', bridge: 'bridge', pvid: '666' }, { '.id': '*P6', interface: 'wifi7', bridge: 'bridge', pvid: '666' },
    ],
    bridgeVlans: [
      { '.id': '*V1', bridge: 'bridge', 'vlan-ids': '666', tagged: 'ether1,ether2', untagged: 'wifi5,wifi7' },
      { '.id': '*V2', bridge: 'bridge', 'vlan-ids': '1212', tagged: 'ether1,ether2', untagged: 'wifi1,wifi2' },
      { '.id': '*V3', bridge: 'bridge', 'vlan-ids': '1', tagged: '', untagged: 'ether2', dynamic: 'true' },
    ],
    securityProfiles: [],
    ...over,
  };
}
const net = (over: Partial<SiteWifiNetwork> = {}): SiteWifiNetwork =>
  ({ id: 7, ssid: 'Office', passphrase: 'Password1', band: 'both', vlanId: 30, security: 'wpa2-wpa3', ...over });

describe('planSiteWifi, VLAN filtering on', () => {
  it('adds the SSID to both radios, ports on the VLAN, and a new VLAN row tagged on the trunks', () => {
    const p = planSiteWifi([net()], ap());
    expect(p.blocked).toBeNull();
    expect(p.cells.map((c) => [c.radio, c.state, c.iface])).toEqual([['wifi1', 'add', 'wifi3'], ['wifi2', 'add', 'wifi4']]);
    expect(p.steps.map((s) => s.command)).toEqual([
      '/interface/wifi/add', '/interface/wifi/add', '/interface/bridge/port/add', '/interface/bridge/port/add', '/interface/bridge/vlan/add',
    ]);
    expect(p.steps[0].params).toEqual({
      name: 'wifi3', 'master-interface': 'wifi1', 'configuration.ssid': 'Office', 'security.authentication-types': 'wpa2-psk,wpa3-psk',
      'security.passphrase': 'Password1', comment: `mtm-site-wifi:${I}:7`, disabled: 'no',
    });
    expect(p.steps[2].params).toEqual({ bridge: 'bridge', interface: 'wifi3', pvid: '30' });
    expect(p.steps[4].params).toEqual({ bridge: 'bridge', 'vlan-ids': '30', tagged: 'ether1,ether2', untagged: 'wifi3,wifi4' });
    expect(p.cautions.join(' ')).toMatch(/"bridge" gets VLAN 30, tagged on ether1, ether2/);
    expect(p.steps.every((s) => SITE_WIFI_WRITE_COMMANDS.has(s.command))).toBe(true);
  });

  it('takes over an SSID already there by name, and changes only what differs', () => {
    const p = planSiteWifi([net({ ssid: 'IoT', vlanId: 666, passphrase: 'Secret123', security: 'wpa2' })], ap());
    expect(p.cells.map((c) => [c.iface, c.state])).toEqual([['wifi5', 'adopt'], ['wifi7', 'adopt']]);
    expect(p.steps.map((s) => s.command)).toEqual(['/interface/wifi/set', '/interface/wifi/set']);
    expect(p.steps[0].params).toEqual({ '.id': '*wifi5', 'security.authentication-types': 'wpa2-psk', comment: `mtm-site-wifi:${I}:7` });
    expect(p.cautions[0]).toMatch(/wifi5 on wifi1 already broadcasts IoT: MikroMan takes it over and changes security/);
  });

  it('is done once applied: its own SSIDs, matching, need nothing', () => {
    const live = ap();
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) {
      Object.assign(i, { comment: siteWifiTag(I, 7), 'security.authentication-types': 'wpa2-psk' });
    }
    const p = planSiteWifi([net({ ssid: 'IoT', vlanId: 666, passphrase: 'Secret123', security: 'wpa2' })], live);
    expect(p.cells.every((c) => c.state === 'ok')).toBe(true);
    expect(p.steps).toEqual([]);
  });

  it('moves an SSID to another VLAN: PVID, the new row, and out of the old one', () => {
    const live = ap();
    live.interfaces[2].comment = siteWifiTag(I, 7);
    const p = planSiteWifi([net({ ssid: 'IoT', vlanId: 1212, passphrase: 'Secret123', security: 'wpa2', band: '2ghz' })], live);
    const cmds = p.steps.map((s) => [s.command, s.params]);
    expect(cmds).toContainEqual(['/interface/bridge/port/set', { '.id': '*P5', pvid: '1212' }]);
    expect(cmds).toContainEqual(['/interface/bridge/vlan/set', { '.id': '*V1', tagged: 'ether1,ether2', untagged: 'wifi7' }]);
    expect(cmds).toContainEqual(['/interface/bridge/vlan/set', { '.id': '*V2', tagged: 'ether1,ether2', untagged: 'wifi1,wifi2,wifi5' }]);
  });

  it('refuses a VLAN in a range row, or with no trunk to tell the uplink by', () => {
    const ranged = ap({ bridgeVlans: [{ '.id': '*V9', bridge: 'bridge', 'vlan-ids': '20-40', tagged: 'ether1', untagged: '' }] });
    expect(planSiteWifi([net()], ranged).cells[0].notes[0]).toMatch(/shares a row with other VLANs.*20-40/);
    const bare = ap({ bridgeVlans: [] });
    const p = planSiteWifi([net()], bare);
    expect(p.cells.every((c) => c.state === 'blocked')).toBe(true);
    expect(p.cells[0].notes[0]).toMatch(/can't tell which is the uplink/);
    expect(p.steps).toEqual([]);
  });

  it('removes its own SSID once the network is gone, leaving the VLAN row first', () => {
    const live = ap();
    live.interfaces.push({ '.id': '*wifi8', name: 'wifi8', 'master-interface': 'wifi2', 'configuration.ssid': 'Old', comment: siteWifiTag(I, 99) });
    live.bridgePorts.push({ '.id': '*P8', interface: 'wifi8', bridge: 'bridge', pvid: '666' });
    live.bridgeVlans[0].untagged = 'wifi5,wifi7,wifi8';
    const p = planSiteWifi([], live);
    expect(p.removals).toEqual([{ iface: 'wifi8', ssid: 'Old', radio: 'wifi2' }]);
    expect(p.steps.map((s) => [s.command, s.params])).toEqual([
      ['/interface/bridge/vlan/set', { '.id': '*V1', tagged: 'ether1,ether2', untagged: 'wifi5,wifi7' }],
      ['/interface/bridge/port/remove', { '.id': '*P8' }],
      ['/interface/wifi/remove', { '.id': '*wifi8' }],
    ]);
  });

  it('never removes a radio\'s own SSID, and leaves SSIDs it didn\'t make alone', () => {
    const live = ap();
    live.interfaces[0].comment = siteWifiTag(I, 99);
    const p = planSiteWifi([], live);
    expect(p.steps).toEqual([]);
    expect(p.cautions[0]).toMatch(/wifi1 keeps home/);
  });

  it('one band only, and a full radio is refused', () => {
    expect(planSiteWifi([net({ band: '5ghz' })], ap()).cells.map((c) => c.radio)).toEqual(['wifi2']);
    const full = ap();
    full.radios[0]['max-interfaces'] = '2';
    expect(planSiteWifi([net()], full).cells[0]).toMatchObject({ radio: 'wifi1', state: 'blocked' });
  });

  it('refuses a radio CAPsMAN provisions, or one that is a station', () => {
    const p = planSiteWifi([net()], ap({ capsmanOwned: ['wifi1'] }));
    expect(p.cells[0]).toMatchObject({ radio: 'wifi1', state: 'blocked' });
    expect(p.cells[1].state).toBe('add');
    const st = ap();
    st.interfaces[1]['configuration.mode'] = 'station';
    expect(planSiteWifi([net()], st).cells[1].notes[0]).toMatch(/station/);
  });
});

describe('planSiteWifi, VLAN filtering off', () => {
  const off = (over: Partial<SiteWifiLive> = {}) => ap({ bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], ...over });

  it('wifi: the SSID tags its own VLAN; the bridge VLAN table is left alone', () => {
    const p = planSiteWifi([net({ band: '2ghz' })], off());
    expect(p.steps.map((s) => s.command)).toEqual(['/interface/wifi/add', '/interface/bridge/port/add']);
    expect(p.steps[0].params['datapath.vlan-id']).toBe('30');
    expect(p.steps[1].params).toEqual({ bridge: 'bridge', interface: 'wifi3' });
  });

  it('wifi-qcom-ac can\'t: refused, and MTM doesn\'t turn filtering on', () => {
    const p = planSiteWifi([net()], off({ qcomAc: true }));
    expect(p.cells.every((c) => c.state === 'blocked')).toBe(true);
    expect(p.cells[0].notes[0]).toMatch(/wifi-qcom-ac.*Turn it on.*doesn't turn it on by itself/);
    expect(planSiteWifi([net({ vlanId: null })], off({ qcomAc: true })).cells.every((c) => c.state === 'add')).toBe(true);
  });

  it('legacy wireless: a security profile, then the SSID on it with its VLAN tag', () => {
    const live = off({
      pkg: 'wireless', radios: [],
      interfaces: [{ '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false' }],
      bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }], bridgeVlans: [],
    });
    const p = planSiteWifi([net()], live);
    expect(p.cells).toHaveLength(1);
    expect(p.cells[0].notes).toContain('Legacy wireless has no WPA3: WPA2 only.');
    expect(p.steps.map((s) => s.command)).toEqual([
      '/interface/wireless/security-profiles/add', '/interface/wireless/add', '/interface/bridge/port/add',
    ]);
    expect(p.steps[0].params).toMatchObject({ name: `mtm-site-wifi-${I}-7`, 'authentication-types': 'wpa2-psk', 'wpa2-pre-shared-key': 'Password1' });
    expect(p.steps[1].params).toMatchObject({ name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', 'security-profile': `mtm-site-wifi-${I}-7`, 'vlan-mode': 'use-tag', 'vlan-id': '30' });
  });
});

describe('planSiteWifi, the AP itself', () => {
  it('needs a bridge it can tell', () => {
    expect(planSiteWifi([net()], ap({ bridges: [], bridgePorts: [] })).blocked).toMatch(/no bridge/);
    expect(planSiteWifi([net()], ap({ bridges: [{ name: 'a' }, { name: 'b' }], bridgePorts: [] })).blocked).toMatch(/which bridge/);
  });
});

describe('parseSiteWifiNetwork', () => {
  it('checks the form, and an empty password keeps the stored one', () => {
    const err = (b: Record<string, unknown>, stored?: { passphrase: string }) => { const r = parseSiteWifiNetwork(b, stored); return 'error' in r ? r.error : null; };
    const ok = { ssid: 'Office', passphrase: 'Password1' };
    expect(err(ok)).toBeNull();
    expect(err({ ...ok, ssid: '' })).toMatch(/SSID/);
    expect(err({ ...ok, ssid: ' Office' })).toMatch(/space/);
    expect(err({ ...ok, passphrase: 'short' })).toMatch(/8 to 63/);
    expect(err({ ...ok, passphrase: '' })).toMatch(/password/);
    expect(err({ ...ok, vlan_id: 4095 })).toMatch(/4094/);
    expect(err({ ...ok, band: '6ghz' })).toMatch(/band/);
    const kept = parseSiteWifiNetwork({ ssid: 'Office', passphrase: '', vlan_id: '30' }, { passphrase: 'Stored123' });
    expect('network' in kept && kept.network).toEqual({ ssid: 'Office', passphrase: 'Stored123', band: 'both', vlanId: 30, security: 'wpa2-wpa3' });
  });

  it('knows its own SSIDs by their comment, with or without the install', () => {
    expect(parseSiteWifiTag(`mtm-site-wifi:${I}:12`)).toEqual({ install: I, id: 12 });
    expect(parseSiteWifiTag('mtm-site-wifi:12')).toEqual({ install: null, id: 12 });
    expect(parseSiteWifiTag('mtm-site-wifi:x')).toBeNull();
    expect(parseSiteWifiTag('mtm-site-wifi:A1B2C3D4:1')).toBeNull();
    expect(parseSiteWifiTag(undefined)).toBeNull();
  });
});

describe('planSiteWifi, two MikroMans on the same APs', () => {
  // The lab, 2026-12-06: production made IoT its network 2 on three APs. The
  // local stack, with no networks left, then removed them on Apply.
  const shared = () => {
    const live = ap();
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) i.comment = siteWifiTag(OTHER, 2);
    return live;
  };

  it("leaves another install's SSIDs alone, and says so", () => {
    const p = planSiteWifi([], shared());
    expect(p.steps).toEqual([]);
    expect(p.removals).toEqual([]);
    expect(p.cautions.join(' ')).toMatch(/wifi5 \(IoT\) belongs to another MikroMan: left alone/);
  });

  it("won't take over or double the same SSID another install runs", () => {
    const p = planSiteWifi([net({ id: 2, ssid: 'IoT', vlanId: 666, passphrase: 'Secret123', security: 'wpa2' })], shared());
    expect(p.cells.map((c) => [c.iface, c.state])).toEqual([['wifi5', 'blocked'], ['wifi7', 'blocked']]);
    expect(p.cells[0].notes[0]).toMatch(/wifi5 already broadcasts IoT for another MikroMan.*clear that comment/);
    expect(p.steps).toEqual([]);
  });

  it('an older tag with one of its network numbers is its own: kept and brought up to date', () => {
    const live = ap();
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) Object.assign(i, { comment: 'mtm-site-wifi:7', 'security.authentication-types': 'wpa2-psk' });
    const p = planSiteWifi([net({ ssid: 'IoT', vlanId: 666, passphrase: 'Secret123', security: 'wpa2' })], live);
    expect(p.cells.map((c) => [c.iface, c.state])).toEqual([['wifi5', 'update'], ['wifi7', 'update']]);
    expect(p.steps.map((s) => s.params)).toEqual([{ '.id': '*wifi5', comment: siteWifiTag(I, 7) }, { '.id': '*wifi7', comment: siteWifiTag(I, 7) }]);
    expect(p.cautions).toEqual([]);
  });

  it('an older tag with a number the site lacks is left alone, with a note', () => {
    const live = ap();
    live.interfaces[2].comment = 'mtm-site-wifi:6';
    const p = planSiteWifi([], live);
    expect(p.steps).toEqual([]);
    expect(p.cautions[0]).toMatch(/wifi5 \(IoT\) carries an older Site Wi-Fi tag \(mtm-site-wifi:6\).*left alone/);
  });

  it('still removes its own once the network is gone', () => {
    const live = shared();
    live.interfaces.push({ '.id': '*wifi8', name: 'wifi8', 'master-interface': 'wifi2', 'configuration.ssid': 'Old', comment: siteWifiTag(I, 99) });
    const p = planSiteWifi([], live);
    expect(p.removals.map((r) => r.iface)).toEqual(['wifi8']);
  });

  it('legacy: moves its SSID off the older profile name and removes that profile', () => {
    const live = ap({
      pkg: 'wireless', radios: [], bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [],
      interfaces: [
        { '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false' },
        { '.id': '*2', name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', 'security-profile': 'mtm-site-wifi-7', 'vlan-mode': 'use-tag', 'vlan-id': '30', comment: 'mtm-site-wifi:7', disabled: 'false' },
      ],
      bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }, { '.id': '*P2', interface: 'wlan2', bridge: 'bridge' }],
      securityProfiles: [{ '.id': '*S1', name: 'mtm-site-wifi-7', 'authentication-types': 'wpa2-psk', 'wpa2-pre-shared-key': 'Password1' }],
    });
    const p = planSiteWifi([net()], live);
    const cmds = p.steps.map((s) => [s.command, s.params['.id'] ?? s.params.name]);
    expect(cmds).toEqual([
      ['/interface/wireless/security-profiles/add', `mtm-site-wifi-${I}-7`],
      ['/interface/wireless/set', '*2'],
      ['/interface/wireless/security-profiles/remove', '*S1'],
    ]);
    expect(p.steps[1].params).toMatchObject({ 'security-profile': `mtm-site-wifi-${I}-7`, comment: siteWifiTag(I, 7) });
  });
});

describe('Site Wi-Fi security choices (Rich, 2026-12-08)', () => {
  it('each choice is its PSK types', () => {
    expect(siteWifiAuthTypes('wpa')).toEqual(['wpa-psk']);
    expect(siteWifiAuthTypes('wpa-wpa2')).toEqual(['wpa-psk', 'wpa2-psk']);
    expect(siteWifiAuthTypes('wpa2')).toEqual(['wpa2-psk']);
    expect(siteWifiAuthTypes('wpa2-wpa3')).toEqual(['wpa2-psk', 'wpa3-psk']);
    expect(siteWifiAuthTypes('wpa3')).toEqual(['wpa3-psk']);
  });

  it('the form takes all five, and nothing else', () => {
    for (const security of ['wpa', 'wpa-wpa2', 'wpa2', 'wpa2-wpa3', 'wpa3']) {
      expect('network' in parseSiteWifiNetwork({ ssid: 'Office', passphrase: 'Password1', security })).toBe(true);
    }
    const bad = parseSiteWifiNetwork({ ssid: 'Office', passphrase: 'Password1', security: 'wep' });
    expect('error' in bad && bad.error).toMatch(/WPA, WPA\/WPA2, WPA2, WPA2\/WPA3 or WPA3/);
  });

  it('wifi: WPA/WPA2 and WPA3 go on the SSID as they are', () => {
    expect(planSiteWifi([net({ security: 'wpa-wpa2', band: '2ghz' })], ap()).steps[0].params['security.authentication-types']).toBe('wpa-psk,wpa2-psk');
    expect(planSiteWifi([net({ security: 'wpa3', band: '2ghz' })], ap()).steps[0].params['security.authentication-types']).toBe('wpa3-psk');
  });

  it('wifi: an SSID of its own on WPA2 moved to WPA/WPA2 changes only its security', () => {
    const live = ap();
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) {
      Object.assign(i, { comment: siteWifiTag(I, 7), 'security.authentication-types': 'wpa2-psk' });
    }
    const p = planSiteWifi([net({ ssid: 'IoT', vlanId: 666, passphrase: 'Secret123', security: 'wpa-wpa2' })], live);
    expect(p.steps.map((s) => s.params)).toEqual([
      { '.id': '*wifi5', 'security.authentication-types': 'wpa-psk,wpa2-psk', 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'tkip' },
      { '.id': '*wifi7', 'security.authentication-types': 'wpa-psk,wpa2-psk', 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'tkip' },
    ]);
  });

  const legacy = () => ap({
    pkg: 'wireless', radios: [], bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [],
    interfaces: [{ '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false', 'channel-width': '20/40mhz-XX' }],
    bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }],
  });

  it('legacy: WPA/WPA2 is a profile with both keys; WPA3 is refused, not downgraded', () => {
    const p = planSiteWifi([net({ security: 'wpa-wpa2', vlanId: null })], legacy());
    expect(p.steps[0].params).toMatchObject({ 'authentication-types': 'wpa-psk,wpa2-psk', 'wpa-pre-shared-key': 'Password1', 'wpa2-pre-shared-key': 'Password1' });
    expect(p.steps[0].description).toMatch(/\(WPA\/WPA2\)/);
    const w3 = planSiteWifi([net({ security: 'wpa3', vlanId: null })], legacy());
    expect(w3.cells[0].state).toBe('blocked');
    expect(w3.cells[0].notes[0]).toMatch(/no WPA3/);
    expect(w3.steps).toEqual([]);
  });

  it('legacy: a profile moved from WPA2 to WPA/WPA2 says security, not password', () => {
    const live = legacy();
    live.interfaces.push({ '.id': '*2', name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', 'security-profile': `mtm-site-wifi-${I}-7`, comment: siteWifiTag(I, 7), disabled: 'false' });
    live.bridgePorts.push({ '.id': '*P2', interface: 'wlan2', bridge: 'bridge' });
    live.securityProfiles = [{ '.id': '*S1', name: `mtm-site-wifi-${I}-7`, mode: 'dynamic-keys', 'authentication-types': 'wpa2-psk',
      'unicast-ciphers': 'aes-ccm', 'group-ciphers': 'aes-ccm', 'wpa2-pre-shared-key': 'Password1' }];
    const p = planSiteWifi([net({ security: 'wpa-wpa2', vlanId: null })], live);
    expect(p.cells[0].state).toBe('update');
    expect(p.cells[0].notes).toEqual(['security wpa2-psk → wpa-psk,wpa2-psk']);
  });
});

describe('Site Wi-Fi radio settings: channel width', () => {
  const wide = (): SiteWifiLive => {
    const live = ap({
      radios: [
        { interface: 'wifi1', bands: '2ghz-g:20mhz,2ghz-n:20mhz,20/40mhz,2ghz-ax:20mhz,20/40mhz', 'max-interfaces': '9' },
        { interface: 'wifi2', bands: '5ghz-a:20mhz,5ghz-ac:20mhz,20/40mhz,20/40/80mhz,5ghz-ax:20mhz,20/40mhz,20/40/80mhz', 'max-interfaces': '9' },
      ],
    });
    live.interfaces[0]['channel.width'] = '20/40mhz';
    return live;
  };

  it('checks the form: per band, empty leaves it', () => {
    expect(parseSiteWifiRadioSettings({ width_2ghz: '20', width_5ghz: '' })).toEqual({ settings: { ...NO_RADIO_SETTINGS, width2ghz: '20' } });
    expect(parseSiteWifiRadioSettings({})).toEqual({ settings: NO_RADIO_SETTINGS });
    const bad = parseSiteWifiRadioSettings({ width_2ghz: '20/40/80' });
    expect('error' in bad && bad.error).toMatch(/2.4 GHz/);
    expect('error' in parseSiteWifiRadioSettings({ width_5ghz: '320' })).toBe(true);
  });

  it('each package writes it its own way', () => {
    expect(widthValue('wifi', '20/40')).toBe('20/40mhz');
    expect(widthValue('wireless', '20/40')).toBe('20/40mhz-XX');
    expect(widthValue('wireless', '20/40/80')).toBe('20/40/80mhz-XXXX');
  });

  it('nothing chosen: the radios are left alone', () => {
    const p = planSiteWifi([net({ vlanId: null })], wide());
    expect(p.radioChanges).toEqual([]);
    expect(p.steps.some((s) => 'channel.width' in s.params)).toBe(false);
  });

  it('sets the radio (not the SSID), last, and says every SSID on it changes', () => {
    const p = planSiteWifi([net({ vlanId: null })], wide(), { width2ghz: '20', width5ghz: '20/40/80' });
    const last = p.steps.slice(-2);
    expect(last.map((s) => s.params)).toEqual([
      { '.id': '*wifi1', 'channel.width': '20mhz' },
      { '.id': '*wifi2', 'channel.width': '20/40/80mhz' },
    ]);
    expect(last[0].description).toMatch(/wifi1 \(2.4 GHz\): channel width 20\/40mhz → 20mhz/);
    expect(last[1].description).toMatch(/not set → 20\/40\/80mhz/);
    expect(p.radioChanges.map((w) => [w.radio, w.state])).toEqual([['wifi1', 'update'], ['wifi2', 'update']]);
    expect(p.cautions.join(' ')).toMatch(/every SSID on it changes/);
    expect(p.change.kind === 'batch' && p.change.changes.some((c) => c.kind === 'path-object.change' && c.name === 'wifi1')).toBe(true);
  });

  it('already right: nothing to do', () => {
    const live = wide();
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) Object.assign(i, { comment: siteWifiTag(I, 7), 'security.authentication-types': 'wpa2-psk' });
    const p = planSiteWifi([net({ ssid: 'IoT', vlanId: 666, passphrase: 'Secret123', security: 'wpa2' })], live, { width2ghz: '20/40', width5ghz: null });
    expect(p.radioChanges).toEqual([{ radio: 'wifi1', band: '2ghz', setting: 'width', current: '20/40mhz', want: '20/40mhz', state: 'ok', note: null }]);
    expect(p.steps).toEqual([]);
  });

  it("a width the radio can't do is left as it is, with why", () => {
    const p = planSiteWifi([net({ vlanId: null, band: '5ghz' })], wide(), { width2ghz: null, width5ghz: '20/40/80/160' });
    expect(p.radioChanges[0]).toMatchObject({ radio: 'wifi2', state: 'blocked' });
    expect(p.radioChanges[0].note).toMatch(/can't do 20\/40\/80\/160 MHz/);
    expect(p.steps.some((s) => 'channel.width' in s.params)).toBe(false);
  });

  it("only radios carrying the site's SSIDs", () => {
    const p = planSiteWifi([net({ vlanId: null, band: '2ghz' })], wide(), { width2ghz: '20', width5ghz: '20' });
    expect(p.radioChanges.map((w) => w.radio)).toEqual(['wifi1']);
  });

  it('legacy: channel-width with its extension channels; no 160', () => {
    const live = ap({
      pkg: 'wireless', radios: [], bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [],
      interfaces: [{ '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false', 'channel-width': '20/40mhz-XX' }],
      bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }],
    });
    const p = planSiteWifi([net({ vlanId: null, security: 'wpa2' })], live, { width2ghz: '20', width5ghz: null });
    expect(p.steps[p.steps.length - 1]).toMatchObject({ command: '/interface/wireless/set', params: { '.id': '*1', 'channel-width': '20mhz' } });
  });
});

describe('planSiteWifi, roaming without CAPsMAN', () => {
  /** Both radios unfiltered, so only the roaming settings are in the plan. */
  const plain = () => {
    const live = ap({ bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [] });
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) {
      Object.assign(i, { comment: siteWifiTag(I, 7), 'security.authentication-types': 'wpa2-psk' });
    }
    return live;
  };
  const iot = (over: Partial<SiteWifiNetwork> = {}) => net({ ssid: 'IoT', vlanId: null, passphrase: 'Secret123', security: 'wpa2', ...over });

  it('band steering: 2.4 GHz SSIDs of a dual-band network hold back probe replies', () => {
    const p = planSiteWifi([iot()], plain(), { bandSteering: true });
    expect(p.steps).toEqual([expect.objectContaining({ command: '/interface/wifi/set', params: { '.id': '*wifi5', 'steering.2g-probe-delay': 'yes' } })]);
    expect(p.cells.find((c) => c.iface === 'wifi5')?.notes).toContain('band steering off → on');
  });

  it('band steering: a one-band network, or the setting off, takes it off again', () => {
    const live = plain();
    live.interfaces[2]['steering.2g-probe-delay'] = 'true';
    expect(planSiteWifi([iot({ band: '2ghz' })], live, { bandSteering: true }).steps.find((s) => s.params['.id'] === '*wifi5')?.params)
      .toEqual({ '.id': '*wifi5', 'steering.2g-probe-delay': 'no' });
    expect(planSiteWifi([iot()], live).steps[0].params).toEqual({ '.id': '*wifi5', 'steering.2g-probe-delay': 'no' });
    expect(planSiteWifi([iot()], live, { bandSteering: true }).steps).toEqual([]);
  });

  it('band steering on a new SSID', () => {
    const p = planSiteWifi([net({ id: 9, vlanId: null })], plain(), { bandSteering: true });
    const adds = p.steps.filter((s) => s.command === '/interface/wifi/add');
    expect(adds.map((s) => s.params['steering.2g-probe-delay'])).toEqual(['yes', undefined]);
  });

  it('weak-signal rule: one accept rule per network, at the end of the access list', () => {
    const live = plain();
    live.accessList = [{ '.id': '*A1', 'mac-address': '02:00:00:00:30:01', action: 'accept', comment: 'laptop' }];
    const p = planSiteWifi([iot()], live, { roamSignal: -75 });
    expect(p.steps).toEqual([expect.objectContaining({
      command: '/interface/wifi/access-list/add',
      params: { 'ssid-regexp': '^IoT$', 'signal-range': '-75..120', 'allow-signal-out-of-range': '10s', action: 'accept', comment: siteWifiRoamTag(I, 7) },
    })]);
    expect(p.roamRules).toEqual([{ networkId: 7, ssid: 'IoT', state: 'add' }]);
    expect(p.cautions.join(' ')).toMatch(/an access-list rule of its own/);
    expect(p.steps.every((s) => SITE_WIFI_WRITE_COMMANDS.has(s.command))).toBe(true);
  });

  it('weak-signal rule: kept when right, changed when not, removed when off', () => {
    const live = plain();
    const rule = { '.id': '*R', 'ssid-regexp': '^IoT$', 'signal-range': '-75..120', 'allow-signal-out-of-range': '10s', action: 'accept', comment: siteWifiRoamTag(I, 7) };
    live.accessList = [rule];
    expect(planSiteWifi([iot()], live, { roamSignal: -75 }).steps).toEqual([]);
    expect(planSiteWifi([iot()], live, { roamSignal: -70 }).steps[0]).toMatchObject({ command: '/interface/wifi/access-list/set', params: { '.id': '*R', 'signal-range': '-70..120', disabled: 'no' } });
    expect(planSiteWifi([iot()], live).steps[0]).toMatchObject({ command: '/interface/wifi/access-list/remove', params: { '.id': '*R' } });
    // Another MikroMan's rule is left alone.
    live.accessList = [{ ...rule, comment: siteWifiRoamTag(OTHER, 7) }];
    expect(planSiteWifi([iot()], live).steps).toEqual([]);
  });

  it("weak-signal rule: a rule of the AP's own after MTM's puts MTM's back at the end", () => {
    const live = plain();
    live.accessList = [
      { '.id': '*R', 'ssid-regexp': '^IoT$', 'signal-range': '-75..120', 'allow-signal-out-of-range': '10s', action: 'accept', comment: siteWifiRoamTag(I, 7) },
      { '.id': '*X', 'mac-address': '02:00:00:00:30:01', action: 'reject' },
    ];
    expect(planSiteWifi([iot()], live, { roamSignal: -75 }).steps.map((s) => [s.command, s.params['.id'] ?? s.params.comment])).toEqual([
      ['/interface/wifi/access-list/remove', '*R'], ['/interface/wifi/access-list/add', siteWifiRoamTag(I, 7)],
    ]);
  });

  it('weak-signal rule: only for networks on the air here; legacy says it has none', () => {
    // wifi-qcom-ac can't tag Cams' VLAN on the SSID, and the bridge doesn't filter: Cams is blocked here.
    const p = planSiteWifi([iot(), net({ id: 8, ssid: 'Cams', band: '5ghz', vlanId: 30 })], { ...plain(), qcomAc: true }, { roamSignal: -75 });
    expect(p.cells.find((c) => c.networkId === 8)?.state).toBe('blocked');
    expect(p.roamRules.map((r) => r.ssid)).toEqual(['IoT']);
    const legacy = ap({
      pkg: 'wireless', radios: [], bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [],
      interfaces: [{ '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false' }],
      bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }],
    });
    const lp = planSiteWifi([net({ vlanId: null, security: 'wpa2' })], legacy, { roamSignal: -75, bandSteering: true });
    expect(lp.steps.some((s) => s.command.includes('access-list'))).toBe(false);
    expect(lp.cautions.join(' ')).toMatch(/no band steering/);
    expect(lp.cautions.join(' ')).toMatch(/weak signal aren't disconnected/);
  });

  it('SSIDs become whole-name regular expressions', () => {
    expect(ssidRegexp('Home (5G)+.net')).toBe('^Home \\(5G\\)\\+\\.net$');
  });

  it('2.4 GHz spread: the AP takes 1, 6 or 11 by its place in the site, in one write with the width', () => {
    const live = plain();
    const third = planSiteWifi([iot()], live, { channels2ghz: 'spread', width2ghz: '20' }, 2);
    expect(third.steps).toEqual([expect.objectContaining({
      command: '/interface/wifi/set', params: { '.id': '*wifi1', 'channel.width': '20mhz', 'channel.frequency': '2462' },
    })]);
    expect(third.steps[0].description).toMatch(/channel not set → 11 \(2462 MHz\)/);
    expect(planSiteWifi([iot()], live, { channels2ghz: 'spread' }, 3).steps[0].params['channel.frequency']).toBe('2412');
    live.interfaces[0]['channel.frequency'] = '2437';
    expect(planSiteWifi([iot()], live, { channels2ghz: 'spread' }, 1).steps).toEqual([]);
  });

  it('avoid radar channels: skip-dfs-channels=all on 5 GHz, unless pinned to radar channels only', () => {
    const live = plain();
    expect(planSiteWifi([iot()], live, { avoidDfs: true }).steps[0].params).toEqual({ '.id': '*wifi2', 'channel.skip-dfs-channels': 'all' });
    live.interfaces[1]['channel.frequency'] = '5500,5520';
    const p = planSiteWifi([iot()], live, { avoidDfs: true });
    expect(p.steps).toEqual([]);
    expect(p.radioChanges[0]).toMatchObject({ radio: 'wifi2', setting: 'dfs', state: 'blocked' });
    live.interfaces[1]['channel.frequency'] = '5180,5500';
    expect(planSiteWifi([iot()], live, { avoidDfs: true }).steps).toHaveLength(1);
  });

  it('checks the roaming form', () => {
    expect(parseSiteWifiRadioSettings({ band_steering: true, roam_signal: '-75', channels_2ghz: 'spread', avoid_dfs: true }))
      .toEqual({ settings: { ...NO_RADIO_SETTINGS, bandSteering: true, roamSignal: -75, channels2ghz: 'spread', avoidDfs: true } });
    expect('error' in parseSiteWifiRadioSettings({ roam_signal: -50 })).toBe(true);
    expect('error' in parseSiteWifiRadioSettings({ channels_2ghz: '1' })).toBe(true);
  });
});

describe('Site Wi-Fi fast roaming and 5.9 GHz channels (Rich, 2026-12-19)', () => {
  // Older TP-Link plugs never tried to join an SSID with 802.11r on, and two
  // APs on a 5.9 GHz channel had no 5 GHz clients: Site Wi-Fi now owns both.
  const plain = () => {
    const live = ap({ bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [] });
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) {
      Object.assign(i, { comment: siteWifiTag(I, 7), 'security.authentication-types': 'wpa2-psk' });
    }
    return live;
  };
  const iot = (over: Partial<SiteWifiNetwork> = {}) => net({ ssid: 'IoT', vlanId: null, passphrase: 'Secret123', security: 'wpa2', ...over });
  /** The 5 GHz radio of a US cAP ax: it has 5845-5885. */
  const unii4 = (live: SiteWifiLive) => {
    live.radios[1]['5g-channels'] = '5180,5200,5220,5240,5260,5500,5745,5765,5785,5805,5825,5845,5865,5885';
    return live;
  };

  it('fast roaming left on by hand is turned off, ft-over-ds with it', () => {
    const live = plain();
    Object.assign(live.interfaces[2], { 'security.ft': 'true', 'security.ft-over-ds': 'true' });
    const p = planSiteWifi([iot()], live);
    expect(p.steps.find((s) => s.params['.id'] === '*wifi5')?.params).toEqual({ '.id': '*wifi5', 'security.ft': 'no', 'security.ft-over-ds': 'no' });
    expect(p.cells.find((c) => c.iface === 'wifi5')?.notes).toContain('fast roaming on → off');
  });

  it('fast roaming chosen: on for the SSIDs already there and the new ones', () => {
    const p = planSiteWifi([iot()], plain(), { fastRoaming: true });
    expect(p.steps.map((s) => s.params)).toEqual([{ '.id': '*wifi5', 'security.ft': 'yes' }, { '.id': '*wifi7', 'security.ft': 'yes' }]);
    const add = planSiteWifi([iot({ id: 8, ssid: 'Guest' })], plain(), { fastRoaming: true }).steps.filter((s) => s.command === '/interface/wifi/add');
    expect(add).toHaveLength(2);
    expect(add.every((s) => s.params['security.ft'] === 'yes')).toBe(true);
  });

  it('nothing to do when the SSIDs already have fast roaming off', () => {
    expect(planSiteWifi([iot()], plain()).steps).toEqual([]);
  });

  it('a radio with 5.9 GHz channels keeps below them, with or without radar channels', () => {
    const p = planSiteWifi([iot()], unii4(plain()));
    expect(p.steps).toEqual([expect.objectContaining({ command: '/interface/wifi/set', params: { '.id': '*wifi2', 'channel.frequency': '5180-5825' } })]);
    expect(p.steps[0].description).toMatch(/channels not set → 5180-5825 \(no 5\.9 GHz\)/);
    expect(planSiteWifi([iot()], unii4(plain()), { avoidDfs: true }).steps[0].params)
      .toEqual({ '.id': '*wifi2', 'channel.skip-dfs-channels': 'all', 'channel.frequency': '5180-5240,5745-5825' });
  });

  it('a radio without 5.9 GHz channels (most countries) is left as it is', () => {
    expect(planSiteWifi([iot()], plain()).steps).toEqual([]);
  });

  it('a channel list set by hand is left alone, but the plan says when it reaches 5.9 GHz', () => {
    const live = unii4(plain());
    live.interfaces[1]['channel.frequency'] = '5745-5885';
    const p = planSiteWifi([iot()], live);
    expect(p.steps).toEqual([]);
    expect(p.radioChanges).toEqual([expect.objectContaining({ radio: 'wifi2', setting: 'frequency', state: 'blocked' })]);
    live.interfaces[1]['channel.frequency'] = '5180,5745';
    expect(planSiteWifi([iot()], live).radioChanges).toEqual([]);
  });

  it('5.9 GHz allowed again: the list Site Wi-Fi wrote goes, a hand-set one stays', () => {
    const live = unii4(plain());
    live.interfaces[1]['channel.frequency'] = '5180-5825';
    const p = planSiteWifi([iot()], live, { allowUnii4: true });
    expect(p.steps).toEqual([expect.objectContaining({ command: '/interface/wifi/unset', params: { numbers: '*wifi2', 'value-name': 'channel.frequency' } })]);
    expect(p.steps.every((s) => SITE_WIFI_WRITE_COMMANDS.has(s.command))).toBe(true);
    live.interfaces[1]['channel.frequency'] = '5745-5885';
    expect(planSiteWifi([iot()], live, { allowUnii4: true }).steps).toEqual([]);
  });

  it('reads the highest frequency of a list', () => {
    expect(maxFrequency('5180-5240,5745-5825')).toBe(5825);
    expect(maxFrequency('5885')).toBe(5885);
    expect(maxFrequency('')).toBeNull();
  });

  it('checks the form', () => {
    expect(parseSiteWifiRadioSettings({ fast_roaming: true, allow_unii4: true }))
      .toEqual({ settings: { ...NO_RADIO_SETTINGS, fastRoaming: true, allowUnii4: true } });
    expect(parseSiteWifiRadioSettings({})).toEqual({ settings: NO_RADIO_SETTINGS });
  });
});

describe('Site Wi-Fi WPA choices offer TKIP (Rich, 2026-12-19)', () => {
  // WPA devices can only use TKIP; with AES only, "WPA" let in nothing WPA2 didn't.
  const plain = (auth = 'wpa2-psk') => {
    const live = ap({ bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [] });
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) {
      Object.assign(i, { comment: siteWifiTag(I, 7), 'security.authentication-types': auth });
    }
    return live;
  };
  const iot = (over: Partial<SiteWifiNetwork> = {}) => net({ ssid: 'IoT', vlanId: null, passphrase: 'Secret123', security: 'wpa2', ...over });

  it('a new WPA/WPA2 SSID gets TKIP next to AES, and TKIP as the group cipher', () => {
    const add = planSiteWifi([iot({ id: 8, ssid: 'Old', security: 'wpa-wpa2' })], plain()).steps.filter((s) => s.command === '/interface/wifi/add');
    expect(add).toHaveLength(2);
    for (const s of add) expect(s.params).toMatchObject({ 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'tkip' });
    const wpa2 = planSiteWifi([iot({ id: 8, ssid: 'New' })], plain()).steps.filter((s) => s.command === '/interface/wifi/add');
    expect(wpa2.some((s) => 'security.encryption' in s.params || 'security.group-encryption' in s.params)).toBe(false);
  });

  it('an SSID moved to WPA/WPA2 turns TKIP on, and says so', () => {
    const p = planSiteWifi([iot({ security: 'wpa-wpa2' })], plain());
    expect(p.steps.find((s) => s.params['.id'] === '*wifi5')?.params).toEqual({
      '.id': '*wifi5', 'security.authentication-types': 'wpa-psk,wpa2-psk', 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'tkip',
    });
    expect(p.cells.find((c) => c.iface === 'wifi5')?.notes).toContain('TKIP off → on');
  });

  it('nothing to do when TKIP is already on, in whatever order RouterOS prints it', () => {
    const live = plain('wpa-psk,wpa2-psk');
    for (const i of live.interfaces.filter((x) => x['configuration.ssid'] === 'IoT')) {
      Object.assign(i, { 'security.encryption': 'tkip,ccmp', 'security.group-encryption': 'tkip' });
    }
    expect(planSiteWifi([iot({ security: 'wpa-wpa2' })], live).steps).toEqual([]);
  });

  it('back to WPA2: TKIP comes off, other ciphers set by hand stay', () => {
    const live = plain();
    Object.assign(live.interfaces[2], { 'security.encryption': 'tkip,ccmp,gcmp', 'security.group-encryption': 'tkip' });
    const p = planSiteWifi([iot()], live);
    expect(p.steps.find((s) => s.params['.id'] === '*wifi5')?.params).toEqual({ '.id': '*wifi5', 'security.encryption': 'ccmp,gcmp', 'security.group-encryption': 'ccmp' });
    expect(p.cells.find((c) => c.iface === 'wifi5')?.notes).toContain('TKIP on → off');
  });

  it('legacy: the WPA choices put TKIP on the profile, the others keep AES only', () => {
    const live = ap({
      pkg: 'wireless', radios: [], bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [],
      interfaces: [{ '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false', 'channel-width': '20/40mhz-XX' }],
      bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }],
    });
    expect(planSiteWifi([net({ security: 'wpa', vlanId: null })], live).steps[0].params).toMatchObject({ 'unicast-ciphers': 'tkip,aes-ccm', 'group-ciphers': 'tkip' });
    expect(planSiteWifi([net({ security: 'wpa2', vlanId: null })], live).steps[0].params).toMatchObject({ 'unicast-ciphers': 'aes-ccm', 'group-ciphers': 'aes-ccm' });
  });

  it('legacy: a profile already right, listed in another order, is left alone', () => {
    const live = ap({
      pkg: 'wireless', radios: [], bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }], bridgeVlans: [],
      interfaces: [
        { '.id': '*1', name: 'wlan1', band: '2ghz-b/g/n', mode: 'ap-bridge', ssid: 'home', disabled: 'false', 'channel-width': '20/40mhz-XX' },
        { '.id': '*2', name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', 'security-profile': `mtm-site-wifi-${I}-7`, comment: siteWifiTag(I, 7), disabled: 'false' },
      ],
      bridgePorts: [{ '.id': '*P1', interface: 'wlan1', bridge: 'bridge' }, { '.id': '*P2', interface: 'wlan2', bridge: 'bridge' }],
    });
    live.securityProfiles = [{ '.id': '*S1', name: `mtm-site-wifi-${I}-7`, mode: 'dynamic-keys', 'authentication-types': 'wpa2-psk,wpa-psk',
      'unicast-ciphers': 'aes-ccm,tkip', 'group-ciphers': 'tkip', 'wpa-pre-shared-key': 'Password1', 'wpa2-pre-shared-key': 'Password1' }];
    expect(planSiteWifi([net({ security: 'wpa-wpa2', vlanId: null })], live).steps).toEqual([]);
  });
});
