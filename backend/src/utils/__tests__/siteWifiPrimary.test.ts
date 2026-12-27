import {
  planSiteWifi, siteWifiTag, siteWifiProfile, NO_RADIO_SETTINGS, SITE_WIFI_WRITE_COMMANDS, parseSiteWifiRadioSettings,
  type SiteWifiLive, type SiteWifiNetwork, type SiteWifiPlan, type SiteWifiPrimaryInput, type SiteWifiRadioSettings,
} from '../siteWifi';
import { parseOriginal, PRIMARY_KEYS, wifiSetting, type SiteWifiOriginal } from '../siteWifiPrimary';

type Row = Record<string, string>;
const I = 'a1b2c3d4';
const net = (over: Partial<SiteWifiNetwork> = {}): SiteWifiNetwork =>
  ({ id: 7, ssid: 'Office', passphrase: 'Password1', band: 'both', vlanId: null, security: 'wpa2', ...over });
const guest = net({ id: 8, ssid: 'Guest', passphrase: 'Password2' });

/** A wifi-package AP as delivered, with a password somebody set on 2.4 GHz only. */
const wifiAp = (over: Partial<SiteWifiLive> = {}): SiteWifiLive => ({
  pkg: 'wifi', qcomAc: false,
  interfaces: [
    { '.id': '*1', name: 'wifi1', 'configuration.mode': 'ap', 'configuration.ssid': 'MikroTik-AAAA', 'channel.band': '2ghz-ax',
      'security.authentication-types': 'wpa2-psk,wpa3-psk', 'security.passphrase': 'FactoryKey1', disabled: 'false' },
    { '.id': '*2', name: 'wifi2', 'configuration.mode': 'ap', 'configuration.ssid': 'MikroTik-BBBB', 'channel.band': '5ghz-ax', disabled: 'false' },
  ],
  radios: [], capsmanOwned: [],
  bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }],
  bridgePorts: [{ '.id': '*P1', interface: 'ether1', bridge: 'bridge', pvid: '1' },
    { '.id': '*P2', interface: 'wifi1', bridge: 'bridge', pvid: '1' }, { '.id': '*P3', interface: 'wifi2', bridge: 'bridge', pvid: '1' }],
  bridgeVlans: [], securityProfiles: [], accessList: [], registrations: [], management: { ports: ['ether1', 'bridge'] }, managedPeers: [],
  ...over,
});
/** A factory-reset hAP ac on the legacy package: open default SSIDs. */
const legacyAp = (over: Partial<SiteWifiLive> = {}): SiteWifiLive => ({
  ...wifiAp(), pkg: 'wireless',
  interfaces: [
    { '.id': '*1', name: 'wlan1', mode: 'ap-bridge', ssid: 'MikroTik-CCCC', band: '2ghz-b/g/n', 'security-profile': 'default', 'hide-ssid': 'false', 'vlan-mode': 'no-tag', 'vlan-id': '1', 'wds-mode': 'disabled', disabled: 'false' },
    { '.id': '*2', name: 'wlan2', mode: 'ap-bridge', ssid: 'MikroTik-DDDD', band: '5ghz-a/n/ac', 'security-profile': 'default', 'hide-ssid': 'false', 'vlan-mode': 'no-tag', 'vlan-id': '1', 'wds-mode': 'disabled', disabled: 'false' },
  ],
  bridgePorts: [{ '.id': '*P1', interface: 'ether1', bridge: 'bridge', pvid: '1' },
    { '.id': '*P2', interface: 'wlan1', bridge: 'bridge', pvid: '1' }, { '.id': '*P3', interface: 'wlan2', bridge: 'bridge', pvid: '1' }],
  securityProfiles: [{ '.id': '*0', name: 'default', mode: 'none' }],
  ...over,
});

const onBoth: Partial<SiteWifiRadioSettings> = { primary2ghz: 7, primary5ghz: 7 };
const plan = (networks: SiteWifiNetwork[], live: SiteWifiLive, radio: Partial<SiteWifiRadioSettings> = {}, own: Partial<SiteWifiPrimaryInput> = {}) =>
  planSiteWifi(networks, live, I, { ...NO_RADIO_SETTINGS, ...radio }, 0, { keep: false, originals: {}, ...own });

/** Run a plan's writes against the AP the way RouterOS would, and give the AP after. */
let made = 0;
function apply(live: SiteWifiLive, p: SiteWifiPlan): SiteWifiLive {
  const out = JSON.parse(JSON.stringify(live)) as SiteWifiLive;
  const tables: Record<string, Row[]> = {
    '/interface/wifi': out.interfaces, '/interface/wireless': out.interfaces, '/interface/wireless/security-profiles': out.securityProfiles,
    '/interface/bridge/port': out.bridgePorts, '/interface/bridge/vlan': out.bridgeVlans, '/interface/wifi/access-list': out.accessList!,
  };
  for (const s of p.steps) {
    expect(SITE_WIFI_WRITE_COMMANDS.has(s.command)).toBe(true);
    const at = s.command.lastIndexOf('/');
    const rows = tables[s.command.slice(0, at)];
    const verb = s.command.slice(at + 1);
    const printed = Object.fromEntries(Object.entries(s.params).map(([k, v]) => [k, v === 'yes' ? 'true' : v === 'no' ? 'false' : v]));
    if (verb === 'add') { rows.push({ '.id': `*N${++made}`, ...printed }); continue; }
    const i = rows.findIndex((r) => r['.id'] === (s.params['.id'] ?? s.params['numbers']));
    expect(i).toBeGreaterThanOrEqual(0);
    if (verb === 'remove') rows.splice(i, 1);
    else if (verb === 'unset') delete rows[i][s.params['value-name']];
    else Object.assign(rows[i], printed);
  }
  return out;
}
const ssids = (live: SiteWifiLive) => live.interfaces.map((i) => `${i['master-interface'] ?? '-'}/${i['name']}:${i['configuration.ssid'] ?? i['ssid']}`).sort();
/** Only what an empty value and no value both say. */
const tidy = (rows: Row[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '')));

describe('Site Wi-Fi on the radio itself (#705)', () => {
  it('changes nothing until a network is chosen', () => {
    const p = plan([net()], wifiAp());
    expect(p.cells.map((c) => c.state)).toEqual(['add', 'add']);
    expect([p.primary, p.record, p.forget, p.needsPath]).toEqual([[], {}, [], false]);
    expect(p.steps.some((s) => s.command.endsWith('/set'))).toBe(false);
  });

  it('replaces the factory SSID, says so, and records what was there', () => {
    const live = wifiAp({ registrations: [{ interface: 'wifi1' }, { interface: 'wifi1' }] });
    const p = plan([net(), guest], live, onBoth);
    expect(p.cells.map((c) => [c.networkId, c.radio, c.state, c.iface])).toEqual([
      [7, 'wifi1', 'replace', 'wifi1'], [7, 'wifi2', 'replace', 'wifi2'], [8, 'wifi1', 'add', 'wifi3'], [8, 'wifi2', 'add', 'wifi4']]);
    expect(p.primary).toEqual([
      { radio: 'wifi1', band: '2ghz', action: 'take', from: 'MikroTik-AAAA', to: 'Office', state: 'update', note: null },
      { radio: 'wifi2', band: '5ghz', action: 'take', from: 'MikroTik-BBBB', to: 'Office', state: 'update', note: null }]);
    expect(p.cautions[0]).toMatch(/wifi1 \(the radio itself\) stops broadcasting MikroTik-AAAA and broadcasts Office instead.*2 on it now.*drops/);
    expect(p.record['wifi1']).toMatchObject({ ssid: 'MikroTik-AAAA', open: false, iface: { 'security.passphrase': 'FactoryKey1', comment: null } });
    expect(p.record['wifi2']).toMatchObject({ open: true, iface: { 'security.passphrase': null } });
    // Neither password is in anything a person reads.
    expect(JSON.stringify([p.cautions, p.cells, p.primary, p.steps.map((s) => s.description)])).not.toMatch(/FactoryKey1|Password1/);

    const after = apply(live, p);
    expect(ssids(after)).toEqual(['-/wifi1:Office', '-/wifi2:Office', 'wifi1/wifi3:Guest', 'wifi2/wifi4:Guest']);
    const again = plan([net(), guest], after, onBoth, { originals: p.record });
    expect(again.steps).toEqual([]);
    expect(again.primary.map((x) => x.state)).toEqual(['ok', 'ok']);
    expect([again.record, again.forget]).toEqual([{}, []]);
  });

  it.each([['wifi', wifiAp()], ['legacy', legacyAp()]])('%s: turning it off puts back exactly what was there, and the network goes beside it', (_, live) => {
    const p = plan([net()], live, onBoth);
    const taken = apply(live, p);
    const off = plan([net()], taken, {}, { originals: p.record });
    expect(off.primary.map((x) => [x.action, x.state, x.from])).toEqual([['restore', 'update', 'Office'], ['restore', 'update', 'Office']]);
    expect(off.forget).toEqual(live.interfaces.map((i) => i['name']));
    expect(off.cautions.join(' ')).toMatch(/has no password: anyone in reach can join it/);
    const back = apply(taken, off);
    expect(tidy(back.interfaces.slice(0, 2))).toEqual(live.interfaces);
    expect(back.bridgePorts.slice(0, 3)).toEqual(live.bridgePorts);
    expect(back.interfaces.slice(2).map((i) => i['configuration.ssid'] ?? i['ssid'])).toEqual(['Office', 'Office']);
    expect(plan([net()], back).steps).toEqual([]);
  });

  it('the opt-out and a network taken off the list both restore; a legacy profile nobody uses goes', () => {
    const live = legacyAp();
    const p = plan([net()], live, onBoth);
    const taken = apply(live, p);
    expect(taken.securityProfiles.map((x) => x['name'])).toContain(siteWifiProfile(I, 7));
    expect(plan([net()], taken, onBoth, { keep: true, originals: p.record }).primary[0].action).toBe('restore');
    const gone = apply(taken, plan([], taken, {}, { originals: p.record }));
    expect(tidy(gone.interfaces)).toEqual(live.interfaces);
    expect(gone.securityProfiles.map((x) => x['name'])).toEqual(['default']);
  });

  it('moves the network off its virtual SSID, leaving no second copy', () => {
    const live = apply(wifiAp(), plan([net(), guest], wifiAp()));
    expect(ssids(live)).toHaveLength(6);
    const p = plan([net(), guest], live, onBoth);
    expect(p.removals.map((r) => r.ssid)).toEqual(['Office', 'Office']);
    const after = apply(live, p);
    expect(after.interfaces.map((i) => i['configuration.ssid']).sort()).toEqual(['Guest', 'Guest', 'Office', 'Office']);
    expect(after.bridgePorts).toHaveLength(5);
    expect(plan([net(), guest], after, onBoth, { originals: p.record }).steps).toEqual([]);
  });

  it('a full radio has room: the virtual one goes before the count', () => {
    const live = apply(wifiAp(), plan([net()], wifiAp()));
    live.radios = [{ interface: 'wifi1', bands: '2ghz-ax:20mhz', 'max-interfaces': '2' }];
    expect(plan([guest, net()], live, onBoth).cells.filter((c) => c.radio === 'wifi1').map((c) => c.state)).toEqual(['add', 'replace']);
  });

  it('choosing another network swaps them, and the first record stays', () => {
    const p1 = plan([net(), guest], wifiAp(), onBoth);
    const one = apply(wifiAp(), p1);
    const p2 = plan([net(), guest], one, { primary2ghz: 8, primary5ghz: 8 }, { originals: p1.record });
    expect(p2.record).toEqual({});
    const two = apply(one, p2);
    expect(two.interfaces.map((i) => [i['configuration.ssid'], !!i['master-interface']]).sort()).toEqual([['Guest', false], ['Guest', false], ['Office', true], ['Office', true]]);
    expect(tidy(apply(two, plan([], two, {}, { originals: p1.record })).interfaces)).toEqual(wifiAp().interfaces);
  });

  it('one band only leaves the other radio alone', () => {
    const p = plan([net()], wifiAp(), { primary2ghz: 7 });
    expect(p.cells.map((c) => c.state)).toEqual(['replace', 'add']);
    expect(plan([net({ band: '5ghz' })], wifiAp(), { primary2ghz: 7 }).primary).toEqual([]);
  });

  it('an SSID that is already the site\'s stays on its radio when the choice goes', () => {
    const live = wifiAp();
    live.interfaces[0]['configuration.ssid'] = 'Guest';
    const p = plan([net(), guest], live, { primary2ghz: 7 });
    const taken = apply(live, p);
    const off = plan([net(), guest], taken, {}, { originals: p.record });
    expect(off.primary).toMatchObject([{ action: 'take', to: 'Guest' }]);
    const back = apply(taken, off);
    expect(back.interfaces.filter((i) => i['configuration.ssid'] === 'Guest' && (i['name'] === 'wifi1' || i['master-interface'] === 'wifi1'))).toHaveLength(1);
  });

  it('VLAN filtering: the radio moves to the network\'s VLAN and back', () => {
    const live = wifiAp({
      bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'true' }],
      bridgeVlans: [{ '.id': '*V1', bridge: 'bridge', 'vlan-ids': '20', tagged: 'ether1', untagged: 'wifi1' }, { '.id': '*V2', bridge: 'bridge', 'vlan-ids': '30', tagged: 'ether1', untagged: '' }],
    });
    live.bridgePorts[1]['pvid'] = '20';
    const n = net({ vlanId: 30 });
    const p = plan([n], live, onBoth);
    const taken = apply(live, p);
    expect(taken.bridgePorts.slice(1).map((x) => x['pvid'])).toEqual(['30', '30']);
    expect(taken.bridgeVlans.map((v) => v['untagged'])).toEqual(['', 'wifi1,wifi2']);
    expect(plan([n], taken, onBoth, { originals: p.record }).steps).toEqual([]);
    const back = apply(taken, plan([], taken, {}, { originals: p.record }));
    expect(back.bridgePorts).toEqual(live.bridgePorts);
    expect(back.bridgeVlans).toEqual(live.bridgeVlans);
    // A network without a VLAN takes the radio out of the one it was in.
    const plain = apply(live, plan([net()], live, onBoth));
    expect(plain.bridgePorts[1]['pvid']).toBe('1');
    expect(plain.bridgeVlans[0]['untagged']).toBe('');
  });

  it('a VLAN the SSID tagged by itself goes, also when it comes from a profile', () => {
    const live = wifiAp({ configurations: [{ name: 'cfg', ssid: 'FromProfile', 'hide-ssid': 'true', datapath: 'dp' }], datapaths: [{ name: 'dp', 'vlan-id': '99' }] });
    live.interfaces[0] = { '.id': '*1', name: 'wifi1', configuration: 'cfg', 'channel.band': '2ghz-ax', disabled: 'false' };
    const p = plan([net()], live, { primary2ghz: 7 });
    expect(p.primary[0].from).toBe('FromProfile');
    const set = p.steps.find((s) => s.params['.id'] === '*1')!.params;
    expect(set).toMatchObject({ 'datapath.vlan-id': 'none', 'configuration.hide-ssid': 'no', 'configuration.ssid': 'Office' });
    const taken = apply(live, p);
    expect(plan([net()], taken, { primary2ghz: 7 }, { originals: p.record }).steps.filter((s) => s.params['.id'] === '*1')).toEqual([]);
    expect(tidy(apply(taken, plan([], taken, {}, { originals: p.record })).interfaces)).toEqual(live.interfaces);
  });

  describe('refuses, keeps the radio\'s SSID, and still puts the network beside it', () => {
    const refused = (live: SiteWifiLive, why: RegExp, networks = [net()]) => {
      const p = plan(networks, live, { primary2ghz: 7 });
      expect(p.primary[0]).toMatchObject({ action: 'take', state: 'blocked' });
      expect(p.primary[0].note).toMatch(why);
      expect(p.record).toEqual({});
      expect(p.steps.some((s) => s.params['.id'] === live.interfaces[0]['.id'])).toBe(false);
      return p;
    };
    it('management through the radio, or not known', () => {
      const p = refused(wifiAp({ management: { ports: ['wifi1'] } }), /MikroMan reaches this access point through wifi1/);
      expect(p.cells[0].state).toBe('add');
      refused(wifiAp({ management: null }), /couldn't tell which way/);
    });
    it('another managed device on its SSID', () => { refused(wifiAp({ managedPeers: [{ radio: 'wifi1', name: 'shed-ap' }] }), /shed-ap is connected through wifi1/); });
    it('a station on the radio, WDS, or a CAPsMAN radio', () => {
      const st = wifiAp();
      st.interfaces.push({ '.id': '*9', name: 'wifi9', 'master-interface': 'wifi1', 'configuration.mode': 'station-bridge', 'configuration.ssid': 'Upstream' });
      refused(st, /wifi9 is a station \(an uplink\) on wifi1/);
      const wds = legacyAp();
      wds.interfaces[0]['wds-mode'] = 'dynamic';
      refused(wds, /uses WDS/);
      refused(wifiAp({ capsmanOwned: ['wifi1'] }), /CAPsMAN/);
    });
    it('a radio outside the bridge, or another MikroMan\'s', () => {
      const out = wifiAp();
      out.bridgePorts.splice(1, 1);
      refused(out, /isn't in a bridge/);
      const theirs = wifiAp();
      theirs.interfaces[0]['comment'] = siteWifiTag('ffee0011', 3);
      refused(theirs, /another MikroMan/);
    });
    it('a password it can\'t read, so couldn\'t put back', () => {
      const live = wifiAp();
      delete live.interfaces[0]['security.passphrase'];
      refused(live, /sensitive policy/);
    });
  });

  it('a record is used only while the radio carries our tag', () => {
    const p = plan([net()], wifiAp(), onBoth);
    // Put back by Change Guard, or set up by hand since: nothing to restore, and the record goes.
    const stale = plan([net()], wifiAp(), {}, { originals: p.record });
    expect(stale.primary).toEqual([]);
    expect(stale.forget).toEqual(['wifi1', 'wifi2']);
    // Taken again: recorded afresh rather than forgotten.
    const again = plan([net()], wifiAp(), onBoth, { originals: p.record });
    expect(Object.keys(again.record)).toEqual(['wifi1', 'wifi2']);
    expect(again.forget).toEqual([]);
  });

  it('won\'t restore through management, from a record it can\'t read, or onto another package', () => {
    const p = plan([net()], wifiAp(), { primary2ghz: 7 });
    const taken = apply(wifiAp(), p);
    const note = (live: SiteWifiLive, originals: Record<string, SiteWifiOriginal | null>) => {
      const r = plan([net()], live, {}, { originals });
      expect(r.primary[0]).toMatchObject({ action: 'restore', state: 'blocked' });
      expect(r.steps.some((s) => s.params['.id'] === '*1' || s.params['numbers'] === '*1')).toBe(false);
      expect(r.forget).toEqual([]);
      return r.primary[0].note;
    };
    expect(note({ ...taken, management: { ports: ['wifi1'] } }, p.record)).toMatch(/would cut it off/);
    expect(note(taken, { wifi1: null })).toMatch(/can't be read/);
    expect(note(taken, { wifi1: { ...p.record['wifi1'], pkg: 'wireless' } })).toMatch(/another Wi-Fi package/);
  });

  it('a radio somebody switched off stays off', () => {
    const live = wifiAp();
    live.interfaces[0]['disabled'] = 'true';
    const p = plan([net()], live, { primary2ghz: 7 });
    expect(p.steps.find((s) => s.params['.id'] === '*1')!.params['disabled']).toBeUndefined();
    expect(plan([net()], apply(live, p), { primary2ghz: 7 }, { originals: p.record }).steps).toEqual([]);
  });

  it('reads its records back, and nothing else', () => {
    const { record } = plan([net()], wifiAp(), onBoth);
    expect(parseOriginal(JSON.stringify(record['wifi1']))).toEqual(record['wifi1']);
    for (const bad of ['', 'null', '{}', '[]', '{"pkg":"wifi","ssid":"x"}']) expect(parseOriginal(bad)).toBeNull();
    expect(Object.keys(record['wifi1'].iface)).toEqual(PRIMARY_KEYS.wifi);
    expect(wifiSetting({ name: 'w', security: 'sec' }, 'security.passphrase', { configurations: [], datapaths: [], securities: [{ name: 'sec', passphrase: 'abc' }] })).toBe('abc');
  });

  it('checks the form', () => {
    expect(parseSiteWifiRadioSettings({ primary_2ghz: 7 })).toMatchObject({ settings: { primary2ghz: 7, primary5ghz: null } });
    for (const v of ['7', 0, -1, 1.5, true]) expect(parseSiteWifiRadioSettings({ primary_5ghz: v })).toHaveProperty('error');
  });
});
