import { describe, it, expect, beforeEach } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import api, { remoteSitesApi, type RemoteSiteCreateResponse } from '../services/api';
import { generateWgKeyPair, type WgKeyPair } from './wireguardKeys';
import { createRemoteSite, openingSiteKeys, sealSiteKeys, siteKeysAfter } from './remoteSiteKeys';
import { createOutcome, initialWizard, wizardReducer } from './remoteSiteWizard';

/**
 * The site key's lifecycle in "Connect remote site" (#567), run as the
 * dialog runs it, with the manager's API stubbed at the HTTP layer: the key
 * is made in the browser, only its public half is sent, a site that wasn't
 * kept gets a new key, the private half reaches only the script, and starting
 * over after a removal makes a new key.
 */
const HUB_KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
const SCRIPT = { tunnelAddress: '10.255.0.2/24', hubPublicKey: HUB_KEY, hubEndpoint: '203.0.113.9', hubPort: 13231, hubTunnelAddress: '10.255.0.1' };
const form = { hubId: 3, iface: 'wg-sites', name: 'Shop', siteId: null, endpoint: '', hubAddress: '' };

const sent: InternalAxiosRequestConfig[] = [];
const replies: RemoteSiteCreateResponse[] = [];
const made: WgKeyPair[] = [];
/** The dialog's key maker, remembering each pair so the test can look for its private half. */
const make = () => {
  const pair = generateWgKeyPair();
  made.push(pair);
  return sealSiteKeys(pair);
};
const site = (publicKey: string) => ({
  id: 7, name: 'Shop', hub_device_id: 3, wg_interface: 'wg-sites', tunnel_address: '10.255.0.2/24', hub_tunnel_address: '10.255.0.1/24',
  hub_endpoint: null, subnets: [], public_key: publicKey, site_id: 1, jump_host_id: null, device_id: null, has_device: false, created_by: 'admin',
  created_at: '2026-12-20T10:00:00Z', first_connected_at: null, expired_at: null, expiry_refused: null, expiry_failing: false, expiry_failing_reason: null,
});

beforeEach(() => {
  sent.length = 0;
  replies.length = 0;
  made.length = 0;
  api.defaults.adapter = async (config) => {
    sent.push(config);
    return { data: replies.shift(), status: 200, statusText: 'OK', headers: {}, config };
  };
});

describe('the site key, from making to removal', () => {
  it('sends only the public key, makes a new pair when the site is not kept, and gives the private key only to the script', async () => {
    let keys = openingSiteKeys(false, make)!;
    expect(made).toHaveLength(1);

    // Change Guard put the hub back: nothing kept, so the next try gets a new key.
    replies.push({ message: "Change Guard is putting core back as it was, so Shop wasn't added.", remote_site: null, script: null,
      guard: { protected: true, confirmed: false, auto_reverting: true, unprotected_reason: null } });
    const first = await createRemoteSite(remoteSitesApi, form, keys, false);
    const notKept = createOutcome(first.data, null);
    expect(notKept.kept).toBe(false);
    const before = keys;
    keys = siteKeysAfter(keys, { type: 'created', kept: notKept.kept }, make)!;
    expect(made).toHaveLength(2);
    expect(keys.publicKey).not.toBe(before.publicKey);

    replies.push({ message: 'core is ready for Shop.', remote_site: site(made[1].publicKey), script: SCRIPT });
    const second = await createRemoteSite(remoteSitesApi, form, keys, false);
    const kept = createOutcome(second.data, null);
    expect(kept.kept).toBe(true);
    expect(siteKeysAfter(keys, { type: 'created', kept: true }, make)).toBe(keys);
    expect(made).toHaveLength(2);

    // What went to the manager: each try's public key, and no private key at all.
    const bodies = sent.map((c) => (typeof c.data === 'string' ? JSON.parse(c.data) : c.data));
    expect(bodies.map((b) => b.public_key)).toEqual([made[0].publicKey, made[1].publicKey]);
    for (const b of bodies) expect(Object.keys(b).sort()).toEqual(['hub_device_id', 'name', 'public_key', 'wg_interface']);
    const wire = JSON.stringify(sent.map((c) => [c.url, c.params, c.data, c.headers]));
    for (const p of made) expect(wire).not.toContain(p.privateKey);

    // The wizard's state and the key holder itself never show the private key; the script has the kept pair's only.
    const state = wizardReducer(wizardReducer(initialWizard(), { type: 'pickHub', hub: { deviceId: 3, iface: 'wg-sites' } }),
      { type: 'created', site: second.data.remote_site!, script: second.data.script! });
    for (const p of made) {
      expect(JSON.stringify(state)).not.toContain(p.privateKey);
      expect(JSON.stringify(keys)).not.toContain(p.privateKey);
    }
    const built = keys.script(state.script!);
    expect(built.script).toContain(`private-key="${made[1].privateKey}"`);
    expect(built.script).not.toContain(made[0].privateKey);
    expect(built.objects.length).toBeGreaterThan(0);
  });

  it('makes a fresh pair to start over after the site is removed', () => {
    const keys = openingSiteKeys(false, make)!;
    const fresh = siteKeysAfter(keys, { type: 'removed' }, make)!;
    expect(made).toHaveLength(2);
    expect(fresh.publicKey).toBe(made[1].publicKey);
    expect(fresh.publicKey).not.toBe(keys.publicKey);
  });

  it('has no key for a resumed site: its script was shown once, in another window', () => {
    expect(openingSiteKeys(true, make)).toBeNull();
    expect(made).toEqual([]);
  });
});
