import { classifyScans, ScanRecord } from '../rogueAp';

const scans: ScanRecord[] = [{
  deviceName: 'wAP ax',
  scannedAt: '2026-07-01T12:00:00Z',
  networks: [
    { ssid: 'TestNet', entries: [
      { bssid: 'D0:EA:11:0A:DE:78', signal: -30, band: '2.4 GHz' },        // our own radio
      { bssid: 'AA:BB:CC:DD:EE:01', signal: -55, band: '2.4 GHz', vendor: 'EvilCo' }, // evil twin!
    ]},
    { ssid: 'NeighborNet', security: 'WPA2', entries: [
      { bssid: 'AA:BB:CC:DD:EE:02', signal: -70, band: '5 GHz', vendor: 'Netgear' },
    ]},
    { ssid: '', hidden: true, entries: [
      { bssid: 'AA:BB:CC:DD:EE:03', signal: -80, band: '5 GHz' },
    ]},
  ],
}, {
  deviceName: '2GT-NW-100G',
  scannedAt: '2026-07-01T12:05:00Z',
  networks: [
    // Same evil twin seen stronger from another AP — should dedup, keep strongest
    { ssid: 'TestNet', entries: [{ bssid: 'AA:BB:CC:DD:EE:01', signal: -48, band: '2.4 GHz', vendor: 'EvilCo' }] },
  ],
}];

const ownSsids = new Set(['TestNet', 'IoT']);
const ownBssids = new Set(['d0:ea:11:0a:de:78', 'd0:ea:11:0a:de:79']);

describe('classifyScans', () => {
  const { rogues, neighbors } = classifyScans(scans, ownSsids, ownBssids);

  it('flags a foreign BSSID broadcasting our SSID as rogue (evil twin)', () => {
    expect(rogues).toHaveLength(1);
    expect(rogues[0].bssid).toBe('aa:bb:cc:dd:ee:01');
    expect(rogues[0].ssid).toBe('TestNet');
  });

  it('dedups across scanning devices, keeping the strongest sighting', () => {
    expect(rogues[0].signal).toBe(-48);
    expect(rogues[0].seenBy).toBe('2GT-NW-100G');
  });

  it('ignores our own radios entirely', () => {
    const all = [...rogues, ...neighbors].map(x => x.bssid);
    expect(all).not.toContain('d0:ea:11:0a:de:78');
  });

  it('classifies foreign SSIDs as neighbors, hidden ones labelled', () => {
    expect(neighbors).toHaveLength(2);
    expect(neighbors[0].ssid).toBe('NeighborNet'); // stronger first
    expect(neighbors[1].ssid).toBe('(hidden)');
  });
});

// Outside review J7.
describe('classifyScans per site and spoofed BSSIDs', () => {
  const scan = (siteId: number, ssid: string, bssid: string, freq = 5180) => ({
    deviceName: `ap-${siteId}`, siteId, scannedAt: '2026-10-01T00:00:00Z',
    networks: [{ ssid, entries: [{ bssid, signal: -60, freq }] }],
  });

  it("doesn't call a neighbour a rogue because another site uses the same SSID", () => {
    const bySite = new Map([[1, new Set(['Guest'])], [2, new Set(['Office'])]]);
    const { rogues, neighbors } = classifyScans([scan(2, 'Guest', 'aa:aa:aa:00:00:01')], bySite, new Set());
    expect(rogues).toHaveLength(0);
    expect(neighbors).toHaveLength(1);
  });

  it('still flags a foreign BSSID broadcasting this site’s SSID', () => {
    const bySite = new Map([[1, new Set(['Guest'])]]);
    expect(classifyScans([scan(1, 'Guest', 'aa:aa:aa:00:00:01')], bySite, new Set()).rogues[0].reason).toBe('ssid');
  });

  it('flags our own BSSID heard on a channel that radio is not on', () => {
    const ours = new Set(['bb:bb:bb:00:00:01']);
    const freqs = new Map([['bb:bb:bb:00:00:01', { freq: 5180, at: '2026-10-01T00:05:00Z' }]]);
    expect(classifyScans([scan(1, 'Office', 'BB:BB:BB:00:00:01', 5500)], new Set(['Office']), ours, freqs).rogues[0].reason).toBe('bssid');
    expect(classifyScans([scan(1, 'Office', 'bb:bb:bb:00:00:01', 5180)], new Set(['Office']), ours, freqs).rogues).toHaveLength(0);
  });

  it('not from an old scan: the radio may have changed channel since (auto channel)', () => {
    const ours = new Set(['bb:bb:bb:00:00:01']);
    const freqs = new Map([['bb:bb:bb:00:00:01', { freq: 5240, at: '2026-10-08T00:00:00Z' }]]);
    const { rogues, neighbors } = classifyScans([scan(1, 'Office', 'bb:bb:bb:00:00:01', 5580)], new Set(['Office']), ours, freqs);
    expect(rogues).toHaveLength(0);
    expect(neighbors).toHaveLength(0);
  });
});

describe('classifyScans with trusted SSIDs (UniFi next to MikroTik)', () => {
  const scan = (siteId: number, ssid: string, bssid: string, freq = 5180) => ({
    deviceName: `ap-${siteId}`, siteId, scannedAt: '2026-10-01T00:00:00Z',
    networks: [{ ssid, entries: [{ bssid, signal: -60, freq }] }],
  });
  const bySite = new Map([[1, new Set(['Guest'])], [2, new Set(['Guest'])]]);

  it('lists a foreign AP on a trusted SSID as trusted, not rogue', () => {
    const trusted = new Map([[1, new Set(['Guest'])]]);
    const r = classifyScans([scan(1, 'Guest', 'aa:aa:aa:00:00:01')], bySite, new Set(), new Map(), trusted);
    expect(r.rogues).toHaveLength(0);
    expect(r.trusted).toEqual([expect.objectContaining({ ssid: 'Guest', bssid: 'aa:aa:aa:00:00:01', siteId: 1 })]);
  });

  it('trusts per site: the same SSID elsewhere is still flagged', () => {
    const trusted = new Map([[1, new Set(['Guest'])]]);
    const r = classifyScans([scan(2, 'Guest', 'aa:aa:aa:00:00:01')], bySite, new Set(), new Map(), trusted);
    expect(r.rogues).toHaveLength(1);
    expect(r.trusted).toHaveLength(0);
  });

  it('still flags a copy of our own BSSID on a trusted SSID', () => {
    const ours = new Set(['bb:bb:bb:00:00:01']);
    const freqs = new Map([['bb:bb:bb:00:00:01', { freq: 5180, at: '2026-10-01T00:05:00Z' }]]);
    const trusted = new Map([[1, new Set(['Guest'])]]);
    const r = classifyScans([scan(1, 'Guest', 'bb:bb:bb:00:00:01', 5500)], bySite, ours, freqs, trusted);
    expect(r.rogues[0].reason).toBe('bssid');
    expect(r.trusted).toHaveLength(0);
  });
});
