import { describe, it, expect } from 'vitest';
import { formatReleaseDate, rosChangeText } from './rosChange';
import type { RosChange } from '../services/api';

const change = (c: Partial<RosChange>): RosChange => ({
  change: 'upgrade', from_version: '7.20', to_version: '7.21', at: '2026-12-10T12:30:00Z', source: 'rollout', by: 'alice', rollout_id: 4, ...c,
});
const at = () => 'THEN';

describe('last RouterOS change (#755)', () => {
  it('gives the time and the account for what MikroMan did', () => {
    expect(rosChangeText(change({}), at)).toEqual({ when: 'THEN', who: 'by alice', title: '7.20 → 7.21. In a rollout.' });
    expect(rosChangeText(change({ source: 'device' }), at).title).toContain('device’s page');
    expect(rosChangeText(change({ by: null }), at)).toMatchObject({ who: 'from MikroMan', title: expect.stringContaining('isn’t known') });
  });

  it('gives only the day for a change from outside, and calls a downgrade one', () => {
    const t = rosChangeText(change({ source: 'outside', by: null, change: 'downgrade', from_version: '7.21', to_version: '7.20' }), at);
    expect(t.who).toBe('outside MikroMan');
    expect(t.when).toMatch(/^Downgraded .*2026/);
    expect(t.when).not.toMatch(/\d:\d/);
  });

  it('keeps a release date on its day in every time zone', () => {
    expect(formatReleaseDate('2026-11-12')).toMatch(/12/);
    expect(formatReleaseDate('odd')).toBe('odd');
  });
});
