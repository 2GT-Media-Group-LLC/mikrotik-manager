import { guestFlavor, planCapsmanGuest, planCapsmanGuestRemoval } from '../capsmanGuest';
import { LOGIN_HTML, MTM_PAGES, planPortal, portalTheme } from '../hotspotPortal';
import type { CapsmanLive } from '../capsmanSetup';

const live = (flavor: 'wifi' | 'legacy', over: Partial<CapsmanLive> = {}): CapsmanLive => ({
  flavor, bridges: ['bridge'],
  configurations: [{ '.id': '*C', name: 'mtm-capsman', ssid: 'Office', 'datapath.bridge': 'bridge', country: 'united states' }],
  provisioning: [
    { '.id': '*R', action: 'create-dynamic-enabled', 'master-configuration': 'mtm-capsman', comment: 'mtm capsman' },
    { '.id': '*S', action: 'create-dynamic-enabled', 'master-configuration': 'other' },
  ],
  manager: { enabled: 'true' }, cap: null, radios: [], joinedRadios: flavor === 'legacy' ? ['*1', '*2'] : undefined,
  ...over,
});

describe('capsmanGuest', () => {
  it('legacy: a tunnelled guest configuration on MTM\'s rules, then the joined radios provisioned again', () => {
    const p = planCapsmanGuest({ name: 'guest', ssid: 'Guest WiFi', passphrase: '', bridge: 'guest-br' }, live('legacy'));
    expect(p.problems).toEqual([]);
    expect(p.steps.map((s) => [s.command, s.params])).toEqual([
      ['/caps-man/configuration/add', { name: 'mtm-guest-guest', ssid: 'Guest WiFi', mode: 'ap', 'datapath.bridge': 'guest-br',
        'datapath.local-forwarding': 'no', 'datapath.client-to-client-forwarding': 'no', country: 'united states' }],
      ['/caps-man/provisioning/set', { '.id': '*R', 'slave-configurations': 'mtm-guest-guest' }],
      ['/caps-man/radio/provision', { numbers: '*1,*2' }],
    ]);
  });

  it('wifi: the guest SSID on a VLAN, isolated, with WPA2/WPA3 when it has a password', () => {
    const noVlan = planCapsmanGuest({ name: 'guest', ssid: 'G', passphrase: '', bridge: 'bridge' }, live('wifi'));
    expect(noVlan.problems[0]).toMatch(/needs a VLAN/);
    const p = planCapsmanGuest({ name: 'guest', ssid: 'G', passphrase: 'password1', bridge: 'bridge', vlanId: 50 }, live('wifi'));
    expect(p.steps[0].params).toEqual({ name: 'mtm-guest-guest', ssid: 'G', 'datapath.bridge': 'bridge', 'datapath.vlan-id': '50', 'datapath.client-isolation': 'yes',
      'security.authentication-types': 'wpa2-psk,wpa3-psk', 'security.passphrase': 'password1', country: 'united states' });
    expect(p.warnings.join(' ')).toMatch(/carry VLAN 50 tagged/);
  });

  it('adds itself once, to every enabled rule when MTM has none, and refuses without CAPsMAN', () => {
    const added = live('wifi', {
      configurations: [{ '.id': '*G', name: 'mtm-guest-guest', ssid: 'G', 'datapath.bridge': 'bridge', 'datapath.vlan-id': '50', 'datapath.client-isolation': 'yes' }],
      provisioning: [{ '.id': '*R', action: 'create-dynamic-enabled', 'slave-configurations': 'mtm-guest-guest' }, { '.id': '*T', action: 'create-disabled' }],
    });
    const again = planCapsmanGuest({ name: 'guest', ssid: 'G', passphrase: '', bridge: 'bridge', vlanId: 50 }, added);
    expect(again.steps.map((s) => s.description)).toEqual(['Give the guest SSID to the radios rule *T provisions']);
    expect(planCapsmanGuest({ name: 'g', ssid: 'G', passphrase: '', bridge: 'b', vlanId: 5 }, live('wifi', { manager: { enabled: 'false' } })).problems[0]).toMatch(/isn't a controller/);
    expect(planCapsmanGuest({ name: 'g', ssid: 'G', passphrase: '', bridge: 'b', vlanId: 5 }, live('wifi', { provisioning: [] })).problems[0]).toMatch(/no provisioning rule/);
    // Removing: off the rules (unset when it was the only one on wifi), then the configuration.
    expect(planCapsmanGuestRemoval('guest', added).map((s) => [s.command, s.params])).toEqual([
      ['/interface/wifi/provisioning/unset', { numbers: '*R', 'value-name': 'slave-configurations' }],
      ['/interface/wifi/configuration/remove', { '.id': '*G' }],
    ]);
    expect(guestFlavor({ legacy: live('legacy'), wifi: live('wifi', { manager: { enabled: 'false' } }) })).toBe('legacy');
    expect(guestFlavor({ wifi: live('wifi', { manager: { enabled: 'false' } }) })).toBeNull();
  });
});

describe('hotspotPortal', () => {
  const files = [{ '.id': '*1', name: 'flash/hotspot', type: 'directory' }, { '.id': '*2', name: 'flash/hotspot/login.html', type: '.html file' }];
  const profile = { '.id': '*P', name: 'guest-profile', 'html-directory': 'flash/hotspot' };

  it("copies the router's pages, writes MTM's three, and points the profile at them", () => {
    const steps = planPortal(profile, 'mtm', files);
    expect(steps.map((s) => s.command)).toEqual(['/file/copy', '/file/add', '/file/add', '/file/add', '/ip/hotspot/profile/set']);
    expect(steps[0].params).toEqual({ '.id': '*1', name: 'flash/mtm-hotspot' });
    expect(steps.at(-1)!.params).toEqual({ '.id': '*P', 'html-directory-override': 'flash/mtm-hotspot' });
    // Already there: the pages are written again, nothing copied.
    const again = planPortal({ ...profile, 'html-directory-override': 'flash/mtm-hotspot' }, 'mtm',
      [...files, { '.id': '*D', name: 'flash/mtm-hotspot', type: 'directory' }, { '.id': '*L', name: 'flash/mtm-hotspot/login.html', type: '.html file' }]);
    expect(again.map((s) => s.command)).toEqual(['/file/set', '/file/add', '/file/add']);
    expect(portalTheme({ 'html-directory-override': 'flash/mtm-hotspot' })).toBe('mtm');
    expect(planPortal({ ...profile, 'html-directory-override': 'flash/mtm-hotspot' }, 'routeros', [])).toEqual([
      { command: '/ip/hotspot/profile/set', params: { '.id': '*P', 'html-directory-override': '' }, description: "Show RouterOS's own pages on guest-profile" }]);
    expect(() => planPortal(profile, 'mtm', [])).toThrow(/reset-html/);
  });

  it('keeps the login form RouterOS needs, CHAP included, and small pages', () => {
    for (const v of ['$(link-login-only)', 'name="username"', 'name="password"', 'name="dst"', '$(chap-id)', '$(chap-challenge)', 'hexMD5', '/md5.js', '$(if error)']) {
      expect(LOGIN_HTML).toContain(v);
    }
    for (const html of Object.values(MTM_PAGES)) expect(Buffer.byteLength(html)).toBeLessThan(5000);
  });
});
