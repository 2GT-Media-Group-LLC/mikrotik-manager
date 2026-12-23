import { describe, it, expect } from 'vitest';
import type { RemoteSite, RemoteSiteHub, RemoteSiteStatus } from '../services/api';
import {
  addBody, addFailure, checkEndpoint, checkSiteName, closeWarning, createOutcome, createSiteBody, endpointInUse,
  forwardingOutcome, forwardingState, formatAgo, removeOutcome,
  hubOptions, initialWizard, ipv4Subnet, loginErrors, scriptFileName, scriptInput, siteAction, siteExpired, siteFormErrors, siteSubnet,
  statusView, wizardReducer, expiryFailingReason, removeOffersReview, removeServiceNote, EXPIRY_FAILING_CHIP, ADD_PORTS_NOTE, type WizardState,
} from './remoteSiteWizard';
import { buildRemoteSiteScript } from './remoteSiteScript';

const HUB_KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
const SITE_PUB = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
const SITE_PRIV = 'GHuBhJ/+XyeNSmOEwBmQf0PEKGuEj1FeZEt6aQpKVUs=';

const hub = (over: Partial<RemoteSiteHub> = {}): RemoteSiteHub => ({
  device_id: 3, name: 'core', ip_address: '203.0.113.9', site_id: 1,
  interfaces: [{ name: 'wg-sites', listen_port: 13231, public_key: HUB_KEY, running: true, disabled: false, addresses: ['10.255.0.1/24'], peers: 2 }],
  ssh_forwarding: 'local', forwarding_on: true, jump_host: { id: 4, name: 'core (hub)' }, problem: null, networks: ['10.255.0.1/24', '203.0.113.9/24'],
  fetched_at: '2026-12-20T10:00:00Z', refreshing: false, error: null,
  ...over,
});

const site = (over: Partial<RemoteSite> = {}): RemoteSite => ({
  id: 7, name: 'Shop', hub_device_id: 3, hub_name: 'core', wg_interface: 'wg-sites', tunnel_address: '10.255.0.2/24',
  hub_tunnel_address: '10.255.0.1/24', hub_endpoint: null, subnets: [], devices_behind: 0, public_key: SITE_PUB, site_id: 1, jump_host_id: null,
  device_id: null, device_name: null, has_device: false, created_by: 'admin', created_at: '2026-12-20T10:00:00Z',
  first_connected_at: null, expired_at: null, expiry_refused: null, expiry_failing: false, expiry_failing_reason: null, state: null,
  ...over,
});

const status = (over: Partial<RemoteSiteStatus> = {}): RemoteSiteStatus => ({
  id: 7, state: 'waiting', reason: null, last_handshake_sec: null, rx_bytes: null, tx_bytes: null, endpoint: null,
  device_id: null, has_device: false, ready_to_add: false, expiry_failing: false, expiry_failing_reason: null, suggested_subnets: null, ...over,
});

const SCRIPT = { tunnelAddress: '10.255.0.2/24', hubPublicKey: HUB_KEY, hubEndpoint: '203.0.113.9', hubPort: 13231, hubTunnelAddress: '10.255.0.1' };

describe('the networks behind a site (#711)', () => {
  it('sends them only when there are any, and puts them in the script', () => {
    const f = { hubId: 3, iface: 'wg-sites', name: 'Shop', publicKey: SITE_PUB, siteId: null, endpoint: '', hubAddress: '' };
    expect(createSiteBody({ ...f, subnets: ['192.168.62.0/24'] })).toMatchObject({ subnets: ['192.168.62.0/24'] });
    expect(createSiteBody({ ...f, subnets: [] })).not.toHaveProperty('subnets');
    expect(scriptInput({ ...SCRIPT, subnets: ['192.168.62.0/24'] }, SITE_PRIV).subnets).toEqual(['192.168.62.0/24']);
    expect(scriptInput(SCRIPT, SITE_PRIV)).not.toHaveProperty('subnets');
  });
});

describe('ipv4Subnet', () => {
  it('gives the subnet of an address with its prefix', () => {
    expect(ipv4Subnet('10.255.0.1/24')).toBe('10.255.0.0/24');
    expect(ipv4Subnet('172.16.5.130/26')).toBe('172.16.5.128/26');
    expect(ipv4Subnet('10.0.0.1/32')).toBe('10.0.0.1/32');
  });
  it('is null for IPv6 or anything else', () => {
    expect(ipv4Subnet('fd00::1/64')).toBeNull();
    expect(ipv4Subnet('10.0.0.1')).toBeNull();
    expect(ipv4Subnet('10.0.0.300/24')).toBeNull();
  });
});

describe('hubOptions', () => {
  it('lists each WireGuard interface with its tunnel subnet and listen port', () => {
    expect(hubOptions(hub())).toEqual([{
      key: '3:wg-sites', hubId: 3, hubName: 'core', iface: 'wg-sites', listenPort: 13231, subnet: '10.255.0.0/24',
      ipv4Addresses: ['10.255.0.1/24'], problem: null, warnings: [],
    }]);
  });

  it('blocks every interface of a hub with a problem, with the server\'s words', () => {
    const p = 'MikroMan reaches core through a jump host, so it can\'t be a hub for remote sites yet.';
    expect(hubOptions(hub({ problem: p }))[0].problem).toBe(p);
  });

  it('blocks a hub that could not be read', () => {
    const o = hubOptions(hub({ interfaces: [], error: 'timeout' }));
    expect(o).toEqual([{ key: '3:', hubId: 3, hubName: 'core', iface: '', listenPort: null, subnet: null, ipv4Addresses: [], problem: "Couldn't read core: timeout", warnings: [] }]);
  });

  it('says a hub is still being read', () => {
    const o = hubOptions(hub({ interfaces: [], refreshing: true }));
    expect(o[0].problem).toBe('Reading core…');
  });

  it('blocks an interface with no address, only IPv6, or no listen port or key, and warns for a disabled one', () => {
    const base = hub().interfaces[0];
    const o = hubOptions(hub({
      interfaces: [
        { ...base, name: 'a', addresses: [] },
        { ...base, name: 'b', addresses: ['fd00::1/64'] },
        { ...base, name: 'c', listen_port: null },
        { ...base, name: 'd', public_key: null },
        { ...base, name: 'e', disabled: true },
      ],
    }));
    expect(o.map((x) => x.problem)).toEqual([
      'a has no address on core. Give it one first, such as 10.255.0.1/24: sites get theirs in its subnet.',
      "b has only IPv6 addresses: IPv6 tunnel addresses aren't supported yet.",
      "c has no listen port on core, so sites can't dial it.",
      "d has no public key on core yet.",
      null,
    ]);
    expect(o[4].warnings).toEqual(["e is disabled on core: sites can't connect until it is enabled."]);
  });
});

describe('forwardingState', () => {
  it('is ready with forwarding on and a jump host', () => {
    expect(forwardingState(hub())).toEqual({ ready: true, label: 'Jump host: core (hub)', text: 'SSH forwarding on · jump host core (hub)' });
  });
  it('needs the action when forwarding is off, unknown, or there is no jump host', () => {
    expect(forwardingState(hub({ forwarding_on: false, ssh_forwarding: 'no' }))).toEqual({
      ready: false, label: 'SSH forwarding off', text: "SSH forwarding is off on core, so the manager can't reach sites through it.",
    });
    // Unread is not off: the badge says it couldn't be read.
    expect(forwardingState(hub({ forwarding_on: null, ssh_forwarding: null }))).toEqual({
      ready: false, label: 'SSH forwarding unknown', text: "Couldn't read core's SSH forwarding.",
    });
    expect(forwardingState(hub({ forwarding_on: null, ssh_forwarding: null, jump_host: null })).label).toBe('SSH forwarding unknown');
    expect(forwardingState(hub({ jump_host: null }))).toEqual({
      ready: false, label: 'Not a jump host yet', text: 'SSH forwarding is on, but core is not a jump host yet.',
    });
  });
});

describe('site form validation', () => {
  it('needs a name of 1 to 100 characters with no control characters', () => {
    expect(checkSiteName('Shop')).toBeNull();
    expect(checkSiteName('  ')).toBe('Name the site.');
    expect(checkSiteName('x'.repeat(101))).toBe('Name the site with 1 to 100 characters.');
    expect(checkSiteName('a\nb')).toBe('The name has a line break or control character in it.');
  });

  it('takes an empty endpoint (the default), a host name or an IP address, without a port', () => {
    expect(checkEndpoint('')).toBeNull();
    expect(checkEndpoint('vpn.example.com')).toBeNull();
    expect(checkEndpoint('vpn.example.com.')).toBeNull();
    expect(checkEndpoint('198.51.100.7')).toBeNull();
    expect(checkEndpoint('2001:db8::1')).toBeNull();
    expect(checkEndpoint('vpn.example.com:13231')).toBe('Leave the port out: sites dial the interface\'s listen port.');
    expect(checkEndpoint('[2001:db8::1]:13231')).toBe('Leave the port out: sites dial the interface\'s listen port.');
    expect(checkEndpoint('1.2.3.400')).toBe('Enter the host name or IP address sites dial the hub at.');
    expect(checkEndpoint('bad_name.example')).toBe('Enter the host name or IP address sites dial the hub at.');
    expect(checkEndpoint('-a.example')).toBe('Enter the host name or IP address sites dial the hub at.');
  });

  it('collects the form\'s errors, asking for the subnet when the interface has several IPv4 addresses', () => {
    const one = hubOptions(hub())[0];
    expect(siteFormErrors({ name: 'Shop', endpoint: '', hubAddress: '' }, one)).toEqual({});
    expect(siteFormErrors({ name: '', endpoint: 'x:1', hubAddress: '' }, one)).toEqual({
      name: 'Name the site.', endpoint: 'Leave the port out: sites dial the interface\'s listen port.',
    });
    const two = hubOptions(hub({ interfaces: [{ ...hub().interfaces[0], addresses: ['10.255.0.1/24', '10.254.0.1/24'] }] }))[0];
    expect(siteFormErrors({ name: 'Shop', endpoint: '', hubAddress: '' }, two)).toEqual({
      hubAddress: 'wg-sites has several IPv4 addresses: choose the subnet sites get theirs in.',
    });
    expect(siteFormErrors({ name: 'Shop', endpoint: '', hubAddress: '10.254.0.1/24' }, two)).toEqual({});
  });

  it('names the subnet sites get their address in: the chosen one when the interface has several', () => {
    expect(siteSubnet(hubOptions(hub())[0], '')).toBe('10.255.0.0/24');
    const two = hubOptions(hub({ interfaces: [{ ...hub().interfaces[0], addresses: ['10.255.0.1/24', '10.254.0.1/24'] }] }))[0];
    expect(siteSubnet(two, '')).toBeNull();
    expect(siteSubnet(two, '10.254.0.1/24')).toBe('10.254.0.0/24');
    expect(siteSubnet(two, '10.9.9.1/24')).toBeNull();
  });

  it('shows the endpoint sites will dial: the override, else the hub\'s address, with the listen port', () => {
    expect(endpointInUse('', '203.0.113.9', 13231)).toEqual({ text: '203.0.113.9:13231', private: false });
    expect(endpointInUse(' vpn.example.com ', '203.0.113.9', 13231)).toEqual({ text: 'vpn.example.com:13231', private: false });
    expect(endpointInUse('', '192.168.88.1', 13231)).toEqual({ text: '192.168.88.1:13231', private: true });
    expect(endpointInUse('2001:db8::1', '203.0.113.9', 13231)).toEqual({ text: '[2001:db8::1]:13231', private: false });
  });
});

describe('createSiteBody', () => {
  it('sends the public key and the chosen fields, trimmed, leaving out what is empty', () => {
    expect(createSiteBody({ hubId: 3, iface: 'wg-sites', name: ' Shop ', publicKey: SITE_PUB, siteId: null, endpoint: ' ', hubAddress: '' }))
      .toEqual({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: SITE_PUB });
    expect(createSiteBody({ hubId: 3, iface: 'wg-sites', name: 'Shop', publicKey: SITE_PUB, siteId: 2, endpoint: 'vpn.example.com', hubAddress: '10.254.0.1/24' }))
      .toEqual({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: SITE_PUB, site_id: 2, endpoint: 'vpn.example.com', hub_address: '10.254.0.1/24' });
  });

  it('never carries a private key, even when handed one', () => {
    const form = { hubId: 3, iface: 'wg-sites', name: 'Shop', publicKey: SITE_PUB, siteId: null, endpoint: '', hubAddress: '', privateKey: SITE_PRIV };
    const body = createSiteBody(form);
    expect(JSON.stringify(body)).not.toContain(SITE_PRIV);
    expect(Object.keys(body).sort()).toEqual(['hub_device_id', 'name', 'public_key', 'wg_interface']);
  });
});

describe('scriptInput', () => {
  it('maps the server\'s script values and the browser\'s private key onto the script builder', () => {
    const input = scriptInput(SCRIPT, SITE_PRIV);
    expect(input).toEqual({ ...SCRIPT, privateKey: SITE_PRIV });
    expect(buildRemoteSiteScript(input)).toContain(`private-key="${SITE_PRIV}"`);
  });
  it('names the download after the site', () => {
    expect(scriptFileName('Shop / Lyon 2')).toBe('mtm-remote-site-shop-lyon-2.rsc');
    expect(scriptFileName('***')).toBe('mtm-remote-site.rsc');
  });
});

describe('statusView', () => {
  it('waits, with the last handshake when there was one', () => {
    expect(statusView(status())).toEqual({ tone: 'wait', label: 'Waiting for the first handshake', detail: 'Run the script on the site router. This checks the hub every few seconds.' });
    expect(statusView(status({ last_handshake_sec: 600 }))).toEqual({ tone: 'wait', label: 'Waiting for a handshake', detail: 'The last one was 10m ago. Check the site router can reach the hub.' });
    expect(statusView(status({ reason: "The hub's peer for this site is disabled." }))).toEqual({ tone: 'wait', label: 'Waiting for the first handshake', detail: "The hub's peer for this site is disabled." });
  });
  it('is ready to add once connected, or says it was added', () => {
    expect(statusView(status({ state: 'connected', last_handshake_sec: 12, endpoint: '198.51.100.7:51820', ready_to_add: true })))
      .toEqual({ tone: 'good', label: 'Connected', detail: 'Last handshake 12s ago from 198.51.100.7:51820. Ready to add.' });
    expect(statusView(status({ state: 'connected', last_handshake_sec: 12, device_id: 9, has_device: true })))
      .toEqual({ tone: 'good', label: 'Connected', detail: 'Last handshake 12s ago. Added as a device.' });
    // A router in a site the account can't see: no id, but added all the same.
    expect(statusView(status({ state: 'connected', last_handshake_sec: 12, device_id: null, has_device: true })))
      .toEqual({ tone: 'good', label: 'Connected', detail: 'Last handshake 12s ago. Added as a device.' });
  });
  it('shows the server\'s reason for a changed or missing peer', () => {
    const r = 'The peer\'s comment is now "x", not "mtm-remote-site:7". Fix or remove the peer on the hub first (Network Services → WireGuard).';
    expect(statusView(status({ state: 'changed', reason: r }))).toEqual({ tone: 'bad', label: 'Peer changed on the hub', detail: r });
    expect(statusView(status({ state: 'missing', reason: "The hub has no peer with this site's key any more." })))
      .toEqual({ tone: 'bad', label: 'Peer missing on the hub', detail: "The hub has no peer with this site's key any more. Remove the site and connect it again." });
  });
  it("says an expired site's peer was removed, with the server's reason", () => {
    const r = "The script wasn't run within 30 minutes, so its peer was removed from the hub. Remove the site and start over.";
    expect(statusView(status({ state: 'expired', reason: r }))).toEqual({ tone: 'bad', label: 'Expired', detail: r });
    expect(statusView(status({ state: 'expired' }))).toEqual({ tone: 'bad', label: 'Expired',
      detail: "The script wasn't run in time, so its peer was removed from the hub. Remove the site and start over." });
  });
  it('formats ages', () => {
    expect(formatAgo(0)).toBe('0s');
    expect(formatAgo(59)).toBe('59s');
    expect(formatAgo(185)).toBe('3m 5s');
    expect(formatAgo(600)).toBe('10m');
    expect(formatAgo(7500)).toBe('2h 5m');
  });
});

describe('a site whose expiry keeps failing (S10)', () => {
  const why = "It didn't connect in time, but its peer couldn't be removed from the hub yet (3 tries), so an old script could still connect. Trying again.";
  const failing = { expiry_failing: true, expiry_failing_reason: why };
  it('says so, from its latest status or as listed', () => {
    expect(EXPIRY_FAILING_CHIP).toBe("Couldn't remove its hub peer yet — retrying");
    expect(expiryFailingReason(site(failing))).toBe(why);
    expect(expiryFailingReason(site(), status(failing))).toBe(why);
    // The status is read later than the list.
    expect(expiryFailingReason(site(failing), status())).toBeNull();
    expect(expiryFailingReason(site())).toBeNull();
  });
  it("doesn't once it expired or its router was added", () => {
    expect(expiryFailingReason(site({ ...failing, expired_at: '2026-12-20T11:00:00Z', state: 'expired' }))).toBeNull();
    expect(expiryFailingReason(site(failing), status({ ...failing, state: 'expired' }))).toBeNull();
    expect(expiryFailingReason(site({ ...failing, has_device: true }))).toBeNull();
  });
});

describe('removing an expired site (S10)', () => {
  it('offers no Review changes: its peer is already off the hub, so only the record goes', () => {
    expect(removeOffersReview(true)).toBe(false);
    expect(removeOffersReview(false)).toBe(true);
  });
  it("names the script's /ip service change, which removing the site leaves on the router (R2)", () => {
    expect(removeServiceNote('10.255.0.1/24')).toMatchObject({ menu: '/ip service', description: expect.stringContaining('10.255.0.1/32') });
    expect(removeServiceNote('not an address')).toBeNull();
  });
});

describe('expired sites (S10)', () => {
  const expired = { state: 'expired' as const, expired_at: '2026-12-20T10:31:00Z' };
  it('is expired as listed, or as its latest status says', () => {
    expect(siteExpired(site())).toBe(false);
    expect(siteExpired(site(expired))).toBe(true);
    expect(siteExpired(site(), status({ state: 'expired' }))).toBe(true);
    expect(siteExpired(site(), status())).toBe(false);
  });
  it('offers to start over for an expired site, to resume one still waiting, and neither once added', () => {
    expect(siteAction(site())).toBe('resume');
    expect(siteAction(site(), status({ state: 'connected', ready_to_add: true }))).toBe('resume');
    expect(siteAction(site(expired))).toBe('start_over');
    expect(siteAction(site(), status({ state: 'expired' }))).toBe('start_over');
    expect(siteAction(site({ has_device: true }))).toBeNull();
    expect(siteAction(site(), status({ state: 'connected', has_device: true }))).toBeNull();
  });
  it('resumes an expired site at its handshake step, where it says so', () => {
    expect(initialWizard(site(expired))).toMatchObject({ step: 'wait', script: null });
  });
});

describe('add step login', () => {
  it('needs a preset, or a username and password, and a valid API port', () => {
    expect(loginErrors({ name: 'Shop', presetId: null, username: 'admin', password: 'pw', apiPort: '' })).toBeNull();
    expect(loginErrors({ name: 'Shop', presetId: 5, username: '', password: '', apiPort: '' })).toBeNull();
    expect(loginErrors({ name: 'Shop', presetId: null, username: 'admin', password: '', apiPort: '' }))
      .toBe('Pick a credential preset, or enter a username and password.');
    expect(loginErrors({ name: 'Shop', presetId: null, username: 'admin', password: 'pw', apiPort: '99999' }))
      .toBe('API port must be a number from 1 to 65535.');
    expect(loginErrors({ name: ' ', presetId: 5, username: '', password: '', apiPort: '' })).toBe('Name the device.');
  });
  it('takes only an API port the tunnel firewall rule lets through, typed or from the preset (R6)', () => {
    const login = { name: 'Shop', presetId: null, username: 'admin', password: 'pw' };
    for (const p of ['', '8728', '8729', ' 8729 ']) expect(loginErrors({ ...login, apiPort: p })).toBeNull();
    for (const p of ['22', '8080', '18729']) {
      expect(loginErrors({ ...login, apiPort: p })).toBe(`API port ${p.trim()} can't be used for the site router. The API login uses port 8728 (API) `
        + 'or 8729 (API-SSL); the tunnel also opens 22, but only for SSH. Use 8728 or 8729, or leave it blank.');
    }
    const preset = { name: 'Shop', presetId: 5, username: '', password: '', apiPort: '' };
    expect(loginErrors(preset, 8729)).toBeNull();
    expect(loginErrors(preset, null)).toBeNull();
    expect(loginErrors(preset, 2000)).toBe("The preset's API port, 2000, can't be used for the site router. The API login uses port 8728 (API) "
      + 'or 8729 (API-SSL); the tunnel also opens 22, but only for SSH. Enter the login here instead, with 8728, 8729 or a blank port.');
    expect(ADD_PORTS_NOTE).toBe("The script's firewall rule lets the hub reach the site router on TCP 8728 (API), 8729 (API-SSL) and 22 (SSH) only, "
      + 'so the API port must be 8728 or 8729.');
  });
  it("says to check the site's firewall when the login check timed out (lab, L32)", () => {
    const said = 'Couldn\'t log in to Shop through core within 45 s. Check the firewall.';
    expect(addFailure({ response: { status: 504, data: { error: said, code: 'site_unreachable' } } }))
      .toEqual({ gone: false, retry: true, message: said });
    // A proxy gave up first, with no answer from MikroMan.
    expect(addFailure({ response: { status: 504, data: '<html>504 Gateway Time-out</html>' } })).toEqual({ gone: false, retry: true,
      message: "MikroMan didn't answer in time while logging in to the site router through the hub. Check that the site router's firewall "
        + 'accepts API and SSH from the hub\'s tunnel address above its drop rules (the script places that rule), then try Add again.' });
  });
  it('builds the add body: a preset, or the login with an optional API port', () => {
    expect(addBody({ name: ' Shop ', presetId: 5, username: 'admin', password: 'pw', apiPort: '8729' }))
      .toEqual({ name: 'Shop', device_type: 'router', credential_preset_id: 5 });
    expect(addBody({ name: 'Shop', presetId: null, username: ' admin ', password: 'pw', apiPort: '' }))
      .toEqual({ name: 'Shop', device_type: 'router', api_username: 'admin', api_password: 'pw' });
    expect(addBody({ name: 'Shop', presetId: null, username: 'admin', password: 'pw', apiPort: '8728' }))
      .toEqual({ name: 'Shop', device_type: 'router', api_username: 'admin', api_password: 'pw', api_port: 8728 });
  });
});

describe('wizard steps', () => {
  const picked = { deviceId: 3, iface: 'wg-sites' };
  const run = (s: WizardState, ...actions: Parameters<typeof wizardReducer>[1][]) => actions.reduce(wizardReducer, s);

  it('starts on the hub, or resumes a site at the wait step (done when already added)', () => {
    expect(initialWizard()).toEqual({ step: 'hub', hub: null, site: null, script: null, deviceId: null });
    expect(initialWizard(site())).toMatchObject({ step: 'wait', hub: { deviceId: 3, iface: 'wg-sites' }, site: site(), script: null });
    expect(initialWizard(site({ device_id: 9, has_device: true }))).toMatchObject({ step: 'done', deviceId: 9 });
    // Added, its router in a site the account can't see: done, with nothing to point to.
    expect(initialWizard(site({ device_id: null, has_device: true }))).toMatchObject({ step: 'done', deviceId: null });
  });

  it('goes hub → site → script → wait → add → done', () => {
    let s = run(initialWizard(), { type: 'pickHub', hub: picked });
    expect(s.step).toBe('site');
    s = run(s, { type: 'created', site: site(), script: SCRIPT });
    expect(s).toMatchObject({ step: 'script', site: site(), script: SCRIPT });
    s = run(s, { type: 'scriptDone' });
    expect(s.step).toBe('wait');
    expect(run(s, { type: 'toAdd', status: status() }).step).toBe('wait');
    s = run(s, { type: 'toAdd', status: status({ state: 'connected', ready_to_add: true }) });
    expect(s.step).toBe('add');
    s = run(s, { type: 'added', deviceId: 9 });
    expect(s).toMatchObject({ step: 'done', deviceId: 9, site: { device_id: 9, has_device: true } });
  });

  it('takes a created site only on the site step', () => {
    expect(run(initialWizard(), { type: 'created', site: site(), script: SCRIPT })).toEqual(initialWizard());
    const resumed = initialWizard(site());
    expect(run(resumed, { type: 'created', site: site({ id: 8 }), script: SCRIPT })).toEqual(resumed);
  });

  it('goes back only where nothing is lost: not to the site form once the site exists', () => {
    expect(run(initialWizard(), { type: 'pickHub', hub: picked }, { type: 'back' }).step).toBe('hub');
    const shown = run(initialWizard(), { type: 'pickHub', hub: picked }, { type: 'created', site: site(), script: SCRIPT });
    expect(run(shown, { type: 'back' }).step).toBe('script');
    expect(run(shown, { type: 'scriptDone' }, { type: 'back' }).step).toBe('script');
    // Resumed: the script (and its key) is gone, so there is nothing to go back to.
    expect(run(initialWizard(site()), { type: 'back' }).step).toBe('wait');
    expect(run(initialWizard(site()), { type: 'toAdd', status: status({ state: 'connected', ready_to_add: true }) }, { type: 'back' }).step).toBe('wait');
  });

  it('starts over on the same hub after the site is removed', () => {
    const s = run(initialWizard(site()), { type: 'restart' });
    expect(s).toEqual({ step: 'hub', hub: { deviceId: 3, iface: 'wg-sites' }, site: null, script: null, deviceId: null });
  });

  it('keeps no private key in its state', () => {
    const s = run(initialWizard(), { type: 'pickHub', hub: picked }, { type: 'created', site: site(), script: SCRIPT });
    expect(JSON.stringify(s)).not.toMatch(/private/i);
  });
});

describe('outcomes of the guarded writes', () => {
  const created = { message: 'core is ready for Shop.', remote_site: site(), script: SCRIPT, warnings: ['w1'] };

  it('keeps a created site, with its warnings and a Change Guard note that needs attention', () => {
    expect(createOutcome(created, null)).toEqual({ kept: true, warnings: ['w1'] });
    expect(createOutcome({ ...created, warnings: undefined }, 'Applied without auto-revert protection: x')).toEqual({
      kept: true, warnings: ['Applied without auto-revert protection: x'],
    });
  });

  it("says when Change Guard put the hub back and the site was not kept, in the server's words", () => {
    const back = { message: "Change Guard is putting core back as it was, so Shop wasn't added.", remote_site: null, script: null };
    expect(createOutcome(back, null)).toEqual({ kept: false, tone: 'warn', message: back.message });
  });

  it('treats a failed follow-up or undo as an error and does not go on to the script, even with a site', () => {
    expect(createOutcome({ ...created, follow_up_failed: true }, null)).toEqual({
      kept: false, tone: 'bad',
      message: "core is ready for Shop. The peer was added on the hub, but MikroMan couldn't finish recording the site, so its script isn't shown. "
        + 'Remove the site under Remote sites if it is listed, then try again.',
    });
    expect(createOutcome({ message: 'x', remote_site: null, script: null, undo_failed: true }, null)).toEqual({
      kept: false, tone: 'bad',
      message: "x Change Guard is putting the hub back, but MikroMan couldn't forget the site. Remove it under Remote sites if it is listed, then try again.",
    });
  });

  it('reports forwarding as done only when it stood and nothing after it failed', () => {
    const base = { message: 'core now forwards connections.', forwarding: 'local', changed: true, jump_host: { id: 4, name: 'core (hub)', created: true }, warnings: ['pin'] };
    expect(forwardingOutcome(base)).toEqual({ tone: 'good', message: 'core now forwards connections.', warnings: ['pin'] });
    expect(forwardingOutcome({ ...base, jump_host: null, warnings: [], follow_up_failed: true })).toEqual({
      tone: 'bad', warnings: [],
      message: "core now forwards connections. SSH forwarding is on, but the hub's jump host couldn't be made or set up, so sites can't be reached through it yet. Turn it on again to retry.",
    });
    expect(forwardingOutcome({ ...base, message: 'putting back', undo_failed: true })).toEqual({
      tone: 'bad', warnings: ['pin'],
      message: "putting back Change Guard is putting the hub's SSH settings back, but MikroMan couldn't undo its own part. "
        + "Check the hub's jump host under Security & Access → Credentials → Jump Hosts.",
    });
    const reverting = { protected: true, confirmed: false, auto_reverting: true, unprotected_reason: null };
    expect(forwardingOutcome({ ...base, message: 'back', guard: reverting })).toEqual({ tone: 'warn', message: 'back', warnings: ['pin'] });
  });

  it('closes a removal only once the site is gone; a failed follow-up or undo is an error', () => {
    expect(removeOutcome({ message: 'Shop is removed.', peer: 'removed', device_removed: true })).toEqual({ done: true, tone: 'good', message: 'Shop is removed.' });
    expect(removeOutcome({ message: 'gone', peer: 'missing', device_removed: false })).toEqual({ done: true, tone: 'good', message: 'gone' });
    expect(removeOutcome({ message: 'Shop is removed. Its peer was already taken off core when it expired.', peer: 'expired', device_removed: false }))
      .toEqual({ done: true, tone: 'good', message: 'Shop is removed. Its peer was already taken off core when it expired.' });
    expect(removeOutcome({ message: 'kept', peer: 'kept', device_removed: false })).toEqual({ done: false, tone: 'warn', message: 'kept' });
    expect(removeOutcome({ message: 'maybe', peer: 'unknown', device_removed: false })).toEqual({ done: false, tone: 'warn', message: 'maybe' });
    expect(removeOutcome({ message: 'Shop is removed.', peer: 'removed', device_removed: true, follow_up_failed: true })).toEqual({
      done: false, tone: 'bad', message: "Shop is removed. The peer is gone from the hub, but the site couldn't be removed here. Remove it again.",
    });
    expect(removeOutcome({ message: 'back', peer: 'kept', device_removed: false, undo_failed: true })).toEqual({
      done: false, tone: 'bad', message: "back Change Guard is putting the hub back, but MikroMan couldn't undo its own part. Check the site's status, then remove it again.",
    });
  });
});

describe('addFailure', () => {
  const err = (status: number, data: unknown) => ({ response: { status, data } });
  it('says the site is gone on 404, so the form stops', () => {
    expect(addFailure(err(404, { error: 'Remote site not found' }))).toEqual({
      gone: true, retry: false, message: "This remote site was removed meanwhile, so its router can't be added. Close this and connect it again.",
    });
  });
  it('asks to retry shortly while another add of the site runs', () => {
    expect(addFailure(err(409, { error: 'Shop is already being added as a device. Wait for that to finish.', code: 'already_adding' }))).toEqual({
      gone: false, retry: true, message: 'Shop is already being added as a device. Wait for that to finish.',
    });
    // An add that timed out is still being checked: its own words say when to try again (R1-001).
    const late = 'Shop is still being checked from the last try; wait a minute and Add again.';
    expect(addFailure(err(409, { error: late, code: 'already_adding' }))).toEqual({ gone: false, retry: true, message: late });
    expect(addFailure(err(409, { code: 'already_adding' }))).toEqual({
      gone: false, retry: true, message: 'This site is already being added as a device. Try again in a moment.',
    });
  });
  it("passes any other refusal through in the server's words", () => {
    expect(addFailure(err(409, { error: "core isn't a jump host for devices in this site yet.", code: 'hub_not_jump_host' }))).toEqual({
      gone: false, retry: false, message: "core isn't a jump host for devices in this site yet.",
    });
    expect(addFailure(new Error('Network Error'))).toEqual({ gone: false, retry: false, message: 'Network Error' });
  });
});

describe('closeWarning', () => {
  it('warns before closing while the script, with its private key, is still only here', () => {
    expect(closeWarning('script', true, null)).toBe("The script has this router's private key and is shown only now: MikroMan doesn't keep it. "
      + 'Close anyway? You can resume waiting for the site later, but to see a script again you will have to remove the site and start over.');
    expect(closeWarning('wait', true, null)).toBeNull();
    expect(closeWarning('script', false, null)).toBeNull();
    expect(closeWarning('site', true, null)).toBeNull();
  });

  it('warns before closing while the peer is being added: the key would be lost with the peer kept', () => {
    expect(closeWarning('site', true, 'create')).toBe("MikroMan is still adding the site's peer on the hub, and closing doesn't stop that. "
      + "The peer may still be added, but the script with this router's private key would never be shown: you would have to remove "
      + 'the site and start over. Close anyway?');
  });

  it('warns before closing while the router is being added as a device', () => {
    expect(closeWarning('add', false, 'add')).toBe("MikroMan is still adding the site router as a device, and closing doesn't stop that. "
      + 'Check the Devices list in a moment. Close anyway?');
  });
});
