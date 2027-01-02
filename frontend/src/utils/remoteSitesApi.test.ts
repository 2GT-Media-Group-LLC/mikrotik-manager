import { describe, it, expect, beforeEach } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import api, { previewChanges, remoteSitesApi } from '../services/api';

/** The remote sites API client (#567) against the contract in docs/api.md. */
const sent: InternalAxiosRequestConfig[] = [];
const bodyOf = (c: InternalAxiosRequestConfig) => (typeof c.data === 'string' ? JSON.parse(c.data) : c.data);

beforeEach(() => {
  sent.length = 0;
  api.defaults.adapter = async (config) => {
    sent.push(config);
    const preview = config.headers['X-Preview-Changes'] === '1';
    return { data: preview ? { preview: { steps: [], verdict: null } } : { ok: true }, status: 200, statusText: 'OK', headers: {}, config };
  };
});

const KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';

describe('remoteSitesApi', () => {
  it('lists sites and hubs, asking the hubs to be read again only on refresh', async () => {
    await remoteSitesApi.list();
    await remoteSitesApi.hubs();
    await remoteSitesApi.hubs(true);
    expect(sent.map((c) => [c.method, c.url, c.params])).toEqual([
      ['get', '/remote-sites', undefined],
      ['get', '/remote-sites/hubs', undefined],
      ['get', '/remote-sites/hubs', { refresh: '1' }],
    ]);
  });

  it('creates a site with only the fields the contract names: the public key, never a private one', async () => {
    const body = {
      hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY, site_id: 2,
      endpoint: 'vpn.example.com', hub_address: '10.255.0.1/24',
      // Whatever a caller slips in is not sent.
      privateKey: 'secret', private_key: 'secret',
    } as Parameters<typeof remoteSitesApi.create>[0];
    await remoteSitesApi.create(body);
    expect(sent[0].method).toBe('post');
    expect(sent[0].url).toBe('/remote-sites');
    expect(bodyOf(sent[0])).toEqual({
      hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY, site_id: 2,
      endpoint: 'vpn.example.com', hub_address: '10.255.0.1/24',
    });
    expect(JSON.stringify(bodyOf(sent[0]))).not.toContain('secret');
  });

  it('leaves optional create fields out when not given, and confirms a lockout only when asked', async () => {
    await remoteSitesApi.create({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY });
    await remoteSitesApi.create({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY }, true);
    expect(bodyOf(sent[0])).toEqual({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY });
    expect(bodyOf(sent[1])).toEqual({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY, confirm_lockout: true });
  });

  it('renames a site with only its name', async () => {
    await remoteSitesApi.rename(7, 'Lyon shop');
    expect([sent[0].method, sent[0].url, bodyOf(sent[0])]).toEqual(['put', '/remote-sites/7', { name: 'Lyon shop' }]);
  });

  it('turns on forwarding, reads status, adds and removes at the contract paths', async () => {
    await remoteSitesApi.forwarding(3);
    await remoteSitesApi.status(7);
    await remoteSitesApi.add(7, { api_username: 'admin', api_password: 'pw' });
    await remoteSitesApi.remove(7);
    await remoteSitesApi.remove(7, true);
    expect(sent.map((c) => [c.method, c.url, c.params])).toEqual([
      ['post', '/remote-sites/hubs/3/forwarding', undefined],
      ['get', '/remote-sites/7/status', undefined],
      ['post', '/remote-sites/7/add', undefined],
      ['delete', '/remote-sites/7', undefined],
      ['delete', '/remote-sites/7', { confirm_lockout: 'true' }],
    ]);
    expect(bodyOf(sent[2])).toEqual({ api_username: 'admin', api_password: 'pw' });
  });

  it('reads every listed site\'s status in one request, optionally for one hub', async () => {
    await remoteSitesApi.statuses();
    await remoteSitesApi.statuses(3);
    expect(sent.map((c) => [c.method, c.url, c.params])).toEqual([
      ['get', '/remote-sites/status', undefined],
      ['get', '/remote-sites/status', { hub: 3 }],
    ]);
  });

  it('gives the writes to the hub the Change Guard timeout', async () => {
    await remoteSitesApi.create({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY });
    await remoteSitesApi.forwarding(3);
    await remoteSitesApi.remove(7);
    expect(sent.map((c) => c.timeout)).toEqual([240_000, 240_000, 240_000]);
  });

  it('can be previewed (Review changes): create, forwarding and remove send the preview header', async () => {
    await previewChanges(() => remoteSitesApi.create({ hub_device_id: 3, wg_interface: 'wg-sites', name: 'Shop', public_key: KEY }));
    await previewChanges(() => remoteSitesApi.forwarding(3));
    await previewChanges(() => remoteSitesApi.remove(7));
    expect(sent.map((c) => c.headers['X-Preview-Changes'])).toEqual(['1', '1', '1']);
  });
});
