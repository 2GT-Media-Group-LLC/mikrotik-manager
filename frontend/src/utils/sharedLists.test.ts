import { describe, expect, it } from 'vitest';
import { fromRouter, mergeEntries, parsePasted, planText } from './sharedLists';

describe('shared address lists', () => {
  it('reads pasted lines', () => {
    expect(parsePasted('192.0.2.1 office\n\n# a note\n198.51.100.0/24, branch, east\n192.0.2.5 - 192.0.2.9 pool\n2001:db8::1\t# v6')).toEqual([
      { address: '192.0.2.1', comment: 'office', disabled: false },
      { address: '198.51.100.0/24', comment: 'branch, east', disabled: false },
      { address: '192.0.2.5-192.0.2.9', comment: 'pool', disabled: false },
      { address: '2001:db8::1', comment: 'v6', disabled: false },
    ]);
  });
  it('adds without doubling, and drops empty rows', () => {
    const e = (address: string, comment = '') => ({ address, comment, disabled: false });
    expect(mergeEntries([e('192.0.2.1', 'kept'), e('')], [e('192.0.2.1', 'other'), e('192.0.2.2')])).toEqual([e('192.0.2.1', 'kept'), e('192.0.2.2')]);
  });
  it('takes only the entries a router keeps', () => {
    expect(fromRouter([{ list: 'a', address: '192.0.2.1', dynamic: 'false', disabled: 'true' }, { list: 'a', address: '192.0.2.2', dynamic: 'true' }, { list: 'b', address: '192.0.2.3' }], 'a'))
      .toEqual([{ address: '192.0.2.1', comment: '', disabled: true }]);
  });
  it('says what a sync does', () => {
    const p = { device_id: 1, device_name: 'r', error: null, lockout: null, warning: null, add: ['a', 'b'], change: [], remove: ['c'], others: [], blocked: [] };
    expect(planText(p)).toBe('2 to add, 1 to remove');
    expect(planText({ ...p, add: [], remove: [] })).toBe('Nothing to change');
  });
});
