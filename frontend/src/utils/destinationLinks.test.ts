import { describe, it, expect } from 'vitest';
import { emptyText, reachParam, sessionsLink, sessionsUrlFilters } from './destinationLinks';

const parse = (link: string) => new URL(link, 'https://mtm.example').searchParams;

describe('the LAN / Internet / All filter (#649)', () => {
  it('sends nothing for all', () => {
    expect(reachParam('all')).toBeUndefined();
    expect(reachParam('lan')).toBe('lan');
    expect(reachParam('internet')).toBe('internet');
  });

  it('says which list is empty', () => {
    expect(emptyText('lan')).toBe('No LAN destinations recorded in this range.');
    expect(emptyText('internet')).toBe('No internet destinations recorded in this range.');
    expect(emptyText('all')).toBe('No destinations recorded in this range.');
  });
});

describe('sessionsLink (#649)', () => {
  const since = '2026-12-19T10:00:00.000Z';
  const until = '2026-12-19T12:30:00.000Z';

  it("opens the sessions between the client and the destination, over the list's hours", () => {
    const link = sessionsLink({ remote: '198.51.100.20', clientAddresses: ['192.0.2.10'], since, until });
    expect(link.startsWith('/sessions?')).toBe(true);
    const q = parse(link);
    expect(q.get('address')).toBe('192.0.2.10');
    expect(q.get('peer')).toBe('198.51.100.20');
    expect(q.get('since')).toBe(since);
    expect(q.get('until')).toBe(until);
  });

  it('leaves until out for a range that runs to now', () => {
    const q = parse(sessionsLink({ remote: '10.0.20.7', clientAddresses: ['10.0.10.5'], since, until: null }));
    expect(q.get('until')).toBeNull();
    expect(q.get('since')).toBe(since);
  });

  it("takes the client's address of the destination's family", () => {
    const q = parse(sessionsLink({ remote: '2001:db8::20', clientAddresses: ['192.0.2.10', '2001:db8::10'] }));
    expect(q.get('address')).toBe('2001:db8::10');
    expect(q.get('peer')).toBe('2001:db8::20');
  });

  it('falls back to all of the destination\'s sessions when the client has no such address', () => {
    for (const clientAddresses of [[], null, ['192.0.2.10']]) {
      const q = parse(sessionsLink({ remote: '2001:db8::20', clientAddresses }));
      expect(q.get('address')).toBe('2001:db8::20');
      expect(q.get('peer')).toBeNull();
    }
  });

  it('round-trips through the Sessions page filters', () => {
    const f = sessionsUrlFilters(parse(sessionsLink({ remote: '198.51.100.20', clientAddresses: ['192.0.2.10'], since, until })));
    expect(f).toEqual({ address: '192.0.2.10', peer: '198.51.100.20', device: '', port: '', window: { since, until } });
  });
});

describe('sessionsUrlFilters', () => {
  const p = (s: string) => new URLSearchParams(s);

  it('reads the filters the page already took', () => {
    expect(sessionsUrlFilters(p('address=192.0.2.1&port=443&device=7'))).toEqual(
      { address: '192.0.2.1', peer: '', device: '7', port: '443', window: null });
  });

  it('drops a device that is not an id', () => {
    expect(sessionsUrlFilters(p('device=7;DROP')).device).toBe('');
  });

  it('takes a window from now back to since, or between since and until', () => {
    expect(sessionsUrlFilters(p('since=2026-12-19T10:00:00Z')).window).toEqual({ since: '2026-12-19T10:00:00.000Z', until: null });
    expect(sessionsUrlFilters(p('since=2026-12-19T10:00:00Z&until=2026-12-19T11:00:00Z')).window)
      .toEqual({ since: '2026-12-19T10:00:00.000Z', until: '2026-12-19T11:00:00.000Z' });
  });

  it('ignores a window that is not one', () => {
    for (const q of ['since=yesterday', 'until=2026-12-19T11:00:00Z', 'since=2026-12-19T12:00:00Z&until=2026-12-19T11:00:00Z', 'since=2026-13-45T99:00:00Z']) {
      expect([q, sessionsUrlFilters(p(q)).window]).toEqual([q, null]);
    }
  });
});
