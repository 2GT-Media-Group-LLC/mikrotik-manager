import { fromTechnitium, technitiumAnswers, isTechnitiumBlocked } from '../technitiumLog';
import { summarise } from '../adguardLog';

// Entries as Technitium DNS Server 15.6's Query Logs (Sqlite) app gives them (#636).
const entries = [
  { timestamp: '2026-12-16T18:46:52.6463955Z', clientIpAddress: '192.168.88.20', responseType: 'Cached', rcode: 'NoError', qname: 'www.github.com', qtype: 'A', answer: 'CNAME github.com., A 57.166.80.144' },
  { timestamp: '2026-12-16T18:46:52.6238264Z', clientIpAddress: '192.168.88.20', responseType: 'Blocked', rcode: 'NxDomain', qname: 'ads.example', qtype: 'A', answer: null },
  { timestamp: '2026-12-16T18:46:37.0942513Z', clientIpAddress: '192.168.88.21', responseType: 'Recursive', rcode: 'NoError', qname: 'example.com', qtype: 'A', answer: 'A 104.20.23.154, A 172.66.147.243' },
];

describe('Technitium DNS query log (#636)', () => {
  it('reads the answer records', () => {
    expect(technitiumAnswers('CNAME github.com., A 57.166.80.144')).toEqual([{ type: 'CNAME', value: 'github.com.' }, { type: 'A', value: '57.166.80.144' }]);
    expect(technitiumAnswers(null)).toEqual([]);
  });

  it('knows a blocked lookup', () => {
    expect(isTechnitiumBlocked('Blocked')).toBe(true);
    expect(isTechnitiumBlocked('UpstreamBlockedCached')).toBe(true);
    expect(isTechnitiumBlocked('Recursive')).toBe(false);
  });

  it('counts lookups and the addresses names answered with', () => {
    const { counts, answers, used } = summarise(fromTechnitium(entries), null);
    expect(used).toBe(3);
    expect(counts.find((c) => c.name === 'ads.example')).toMatchObject({ blocked: 1, allowed: 0 });
    expect(answers.map((a) => `${a.name} ${a.ip}`).sort()).toEqual(['example.com 104.20.23.154', 'example.com 172.66.147.243', 'www.github.com 57.166.80.144']);
  });
});
