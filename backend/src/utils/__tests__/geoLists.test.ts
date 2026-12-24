import { parseAsnTsv } from '../asnDatabase';
import {
  listNameError, parseCodes, selectionRanges, rangeToCidrs, desiredEntries, planListSync, entryKey, inEntries, LIST_MARKER, entryComment, isOurEntry, listRoomProblem,
} from '../geoLists';

const tsv = [
  '1.0.0.0\t1.0.0.255\t13335\tUS\tCLOUDFLARENET - Cloudflare, Inc.',
  '1.0.1.0\t1.0.3.255\t13335\tUS\tCLOUDFLARENET - Cloudflare, Inc.',
  '2.56.0.0\t2.56.0.9\t1136\tNL\tKPN - KPN B.V.',
  '5.0.0.0\t5.0.0.255\t1136\tNL\tKPN - KPN B.V.',
  '9.9.9.0\t9.9.9.255\t0\tNone\tNot routed',
  '2001:db8::\t2001:db8:ffff:ffff:ffff:ffff:ffff:ffff\t1136\tNL\tKPN - KPN B.V.',
].join('\n');
const t = parseAsnTsv(tsv);

describe('country and AS address lists (#594)', () => {
  it('checks names and codes', () => {
    expect(listNameError('geo-allow')).toBeNull();
    expect(listNameError('mtm-banned')).toMatch(/brute-force/);
    expect(listNameError('has space')).toMatch(/letters/);
    expect(parseCodes('country', 'nl, us ')).toEqual({ ok: true, codes: ['NL', 'US'] });
    expect(parseCodes('country', ['NLD']).ok).toBe(false);
    expect(parseCodes('asn', 'AS13335 15169 as13335')).toEqual({ ok: true, codes: ['13335', '15169'] });
    expect(parseCodes('asn', 'AS0').ok).toBe(false);
    expect(parseCodes('asn', '').ok).toBe(false);
  });

  it('merges touching ranges of the selection', () => {
    const r = selectionRanges(t, 'country', ['US']);
    expect(r.v4).toEqual([[0x01000000, 0x010003ff]]);
    expect(selectionRanges(t, 'asn', ['1136']).v4.length).toBe(2);
  });

  it('covers a range with the fewest CIDRs', () => {
    expect(rangeToCidrs(0x01000000n, 0x010003ffn, 32)).toEqual(['1.0.0.0/22']);
    expect(rangeToCidrs(0x02380000n, 0x02380009n, 32)).toEqual(['2.56.0.0/29', '2.56.0.8/31']);
    expect(rangeToCidrs(0x0a000005n, 0x0a000005n, 32)).toEqual(['10.0.0.5']);
    expect(rangeToCidrs(0n, 0xffffffffn, 32)).toEqual(['0.0.0.0/0']);
  });

  it('builds a list per family', () => {
    expect(desiredEntries(t, 'country', ['NL'], 'both')).toEqual({ v4: ['2.56.0.0/29', '2.56.0.8/31', '5.0.0.0/24'], v6: ['2001:db8::/32'] });
    expect(desiredEntries(t, 'country', ['NL'], 'ipv4').v6).toEqual([]);
    expect(desiredEntries(t, 'country', ['NL'], 'ipv6').v4).toEqual([]);
  });

  it('refuses a list the router has no room for (#715)', () => {
    const MB = 1024 * 1024;
    // A hAP ac2: 16 MB of storage, most of it RouterOS.
    const hap = { 'free-hdd-space': String(800 * 1024), 'total-hdd-space': String(16 * MB), 'free-memory': String(50 * MB), 'total-memory': String(128 * MB) };
    const add = (n: number, remove = 0, relabel = 0) => ({ add: n, remove, relabel });
    expect(listRoomProblem(hap, add(10_000))).toMatch(/^It has 800 KB of storage free\. This needs about 996 KB, and 512 KB has to stay free\.$/);
    expect(listRoomProblem(hap, add(2_000))).toBeNull();
    // Nearly full: a few more are refused too, but taking entries off never is.
    const full = { ...hap, 'free-hdd-space': '16384' };
    expect(listRoomProblem(full, add(5))).toMatch(/16 KB of storage/);
    expect(listRoomProblem({ ...hap, 'free-hdd-space': '0' }, add(5))).toMatch(/0 KB of storage/);
    expect(listRoomProblem(full, add(5, 500))).toBeNull();
    // Longer notes grow every entry already there.
    expect(listRoomProblem(hap, add(0, 0, 10_000), 'mtm-geo: ' + 'n'.repeat(90))).toMatch(/storage/);
    // Room to store it, but not to load it.
    const roomy = { ...hap, 'free-hdd-space': String(90 * MB), 'total-hdd-space': String(128 * MB), 'free-memory': String(30 * MB) };
    expect(listRoomProblem(roomy, add(100_000))).toMatch(/^It has 30\.0 MB of memory free\. This needs about 23\.8 MB/);
    expect(listRoomProblem(roomy, add(18_000))).toBeNull();
    // Not reported: not held against it.
    expect(listRoomProblem({}, add(100_000))).toBeNull();
    expect(listRoomProblem(undefined, add(100_000))).toBeNull();
  });

  it('adds what is missing and removes only its own extras', () => {
    const current: Record<string, string>[] = [
      { '.id': '*1', address: '1.0.0.0/22', comment: LIST_MARKER },
      { '.id': '*2', address: '8.8.8.8', comment: LIST_MARKER },             // ours, not wanted any more
      { '.id': '*3', address: '9.9.9.9', comment: 'added by hand' },          // someone else's: kept
      { '.id': '*4', address: '5.0.0.0/24', comment: 'by hand' },             // wanted, already there by hand: not added again
      { '.id': '*5', address: '1.0.0.0/22', comment: LIST_MARKER },          // a duplicate of ours: removed
      { '.id': '*6', address: '7.7.7.7', comment: LIST_MARKER, dynamic: 'true' },
    ];
    expect(planListSync(current, ['1.0.0.0/22', '5.0.0.0/24', '2.56.0.0/29', '10.0.0.5/32'])).toEqual({ add: ['2.56.0.0/29', '10.0.0.5/32'], remove: ['*2', '*5'], relabel: [] });
    expect(entryKey('10.0.0.5/32')).toBe('10.0.0.5');
    expect(entryKey('2001:DB8::1/128')).toBe('2001:db8::1');
  });

  it('writes the list\'s notes in the comment, and relabels its entries when they change (Stanley, D85)', () => {
    expect(entryComment(null)).toBe('mtm-geo');
    expect(entryComment('  BG_SK_mtm \nsecond line')).toBe('mtm-geo: BG_SK_mtm');
    expect(entryComment('say "hi"')).toBe('mtm-geo: say hi');
    expect(isOurEntry('mtm-geo')).toBe(true);
    expect(isOurEntry('mtm-geo: BG_SK')).toBe(true);
    expect(isOurEntry('mtm-geography')).toBe(false);
    const current = [
      { '.id': '*1', address: '1.0.0.0/22', comment: LIST_MARKER },               // before notes: relabelled
      { '.id': '*2', address: '5.0.0.0/24', comment: 'mtm-geo: BG_SK' },          // already right
      { '.id': '*3', address: '8.8.8.8', comment: 'mtm-geo: old notes' },         // ours, not wanted: removed
      { '.id': '*4', address: '9.9.9.9', comment: 'by hand' },                    // someone else's
    ];
    expect(planListSync(current, ['1.0.0.0/22', '5.0.0.0/24', '9.9.9.9'], 'mtm-geo: BG_SK'))
      .toEqual({ add: [], remove: ['*3'], relabel: ['*1'] });
  });

  it('tells whether an address is in a list', () => {
    expect(inEntries('1.0.2.7', ['1.0.0.0/22'])).toBe(true);
    expect(inEntries('1.0.4.7', ['1.0.0.0/22'])).toBe(false);
    expect(inEntries('10.0.0.5', ['10.0.0.5'])).toBe(true);
    expect(inEntries('2001:db8:5::1', ['2001:db8::/32'])).toBe(true);
    expect(inEntries('2001:db9::1', ['2001:db8::/32'])).toBe(false);
  });
});
