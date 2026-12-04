import { APP_SIGNATURES, identifyRemote, matchDomain, validAppId, signatureById } from '../appSignatures';

describe('matchDomain', () => {
  it('matches a name or any subdomain of it', () => {
    expect(matchDomain('netflix.com')?.id).toBe('netflix');
    expect(matchDomain('ipv4-c001-sea001-ix.1.oca.nflxvideo.net')?.id).toBe('netflix');
    expect(matchDomain('WWW.Netflix.COM.')?.id).toBe('netflix');
  });
  it('the most specific suffix wins', () => {
    expect(matchDomain('rr3---sn-a5mekn6s.googlevideo.com')?.id).toBe('youtube');
    expect(matchDomain('www.google.com')?.id).toBe('google');
    expect(matchDomain('docs.google.com')?.id).toBe('gworkspace');
    expect(matchDomain('meet.google.com')?.id).toBe('meet');
    expect(matchDomain('teams.microsoft.com')?.id).toBe('teams');
    expect(matchDomain('www.microsoft.com')?.id).toBe('bing');
    expect(matchDomain('download.windowsupdate.com')?.id).toBe('windowsupdate');
  });
  it("doesn't match a name that only ends with the same letters", () => {
    expect(matchDomain('notnetflix.com')).toBeNull();
    expect(matchDomain('example.org')).toBeNull();
  });
});

describe('identifyRemote', () => {
  it('names the service from DNS first', () => {
    expect(identifyRemote(['r1.googlevideo.com'], { asn: 15169, org: 'Google LLC' }, null))
      .toEqual({ id: 'youtube', name: 'YouTube', category: 'video', kind: 'service' });
  });
  it('picks the most specific of several names', () => {
    expect(identifyRemote(['www.google.com', 'rr1.googlevideo.com'], null, null).id).toBe('youtube');
  });
  it('falls back to a single-purpose owner', () => {
    expect(identifyRemote([], { asn: 2906, org: 'Netflix' }, null)).toMatchObject({ id: 'netflix', kind: 'service' });
    expect(identifyRemote([], { asn: 32590, org: 'Valve' }, null)).toMatchObject({ id: 'steam', kind: 'service' });
  });
  it('lists clouds and CDNs as owners, not applications', () => {
    expect(identifyRemote([], { asn: 13335, org: 'Cloudflare' }, null))
      .toEqual({ id: 'asn:13335', name: 'Cloudflare', category: null, kind: 'owner' });
    expect(identifyRemote([], { asn: 16509, org: 'Amazon' }, null).kind).toBe('owner');
  });
  it('local and unknown', () => {
    expect(identifyRemote([], null, 'private')).toMatchObject({ id: 'local:private', name: 'Private network', kind: 'local' });
    expect(identifyRemote([], null, 'cgnat')).toMatchObject({ id: 'local:cgnat', name: 'Carrier-grade NAT', kind: 'local' });
    expect(identifyRemote([], null, 'multicast').name).not.toBe(identifyRemote([], null, 'reserved').name);
    expect(identifyRemote(['host.example'], null, null)).toEqual({ id: 'unknown', name: 'Unidentified', category: null, kind: 'unknown' });
  });
});

describe('the catalogue', () => {
  it('has unique ids, and no suffix claimed twice', () => {
    expect(new Set(APP_SIGNATURES.map((s) => s.id)).size).toBe(APP_SIGNATURES.length);
    const suffixes = APP_SIGNATURES.flatMap((s) => s.domains);
    expect(new Set(suffixes).size).toBe(suffixes.length);
  });
  it('no network is claimed by two services', () => {
    const asns = APP_SIGNATURES.flatMap((s) => s.asns ?? []);
    expect(new Set(asns).size).toBe(asns.length);
  });
  it('validAppId takes ids it hands out, and nothing else', () => {
    for (const id of ['youtube', 'asn:13335', 'local:private', 'unknown']) expect(validAppId(id)).toBe(true);
    for (const id of ['', 'asn:', 'asn:abc', 'local:', 'YouTube', "x'; DROP", 'asn:12345678901']) expect(validAppId(id)).toBe(false);
    expect(signatureById('netflix')?.name).toBe('Netflix');
  });
});
