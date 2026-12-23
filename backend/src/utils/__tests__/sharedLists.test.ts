import { normalizeEntryAddress, parseEntries, planSharedSync, sharedListNameError } from '../sharedLists';

const norm = (a: string, f: 'ipv4' | 'ipv6' = 'ipv4') => { const r = normalizeEntryAddress(a, f); return r.ok ? r.address : null; };

describe('normalizeEntryAddress', () => {
  it('writes an address the way RouterOS shows it', () => {
    expect(norm(' 192.0.2.1/32 ')).toBe('192.0.2.1');
    expect(norm('198.51.100.9/24')).toBe('198.51.100.0/24');
    expect(norm('10.1.2.3/0')).toBe('0.0.0.0/0');
    expect(norm('203.0.113.5 - 203.0.113.9')).toBe('203.0.113.5-203.0.113.9');
    expect(norm('Example.COM')).toBe('example.com');
    expect(norm('2001:0DB8:0::1/128', 'ipv6')).toBe('2001:db8::1');
    expect(norm('2001:db8:1:2:3::9/50', 'ipv6')).toBe('2001:db8:1::/50');
    expect(norm('2001:db8::1-2001:db8::ff', 'ipv6')).toBe('2001:db8::1-2001:db8::ff');
  });
  it('refuses what is not one', () => {
    for (const a of ['', '192.0.2', '192.0.2.300', '192.0.2.1/33', '192.0.2.9-192.0.2.1', 'not an address', '1.2.3.4/24/1', '2001:db8::1', 'printer']) expect(norm(a)).toBeNull();
    expect(norm('192.0.2.1', 'ipv6')).toBeNull();
  });
});

describe('parseEntries', () => {
  it('refuses the same address twice, however it is written', () => {
    expect(parseEntries([{ address: '192.0.2.1' }, { address: '192.0.2.1/32' }], 'ipv4')).toEqual({ ok: false, error: '192.0.2.1 is in the list twice.' });
  });
  it('keeps comments on one line', () => {
    expect(parseEntries([{ address: '192.0.2.1', comment: 'a\nb', disabled: true }], 'ipv4')).toEqual({ ok: true, entries: [{ address: '192.0.2.1', comment: 'a b', disabled: true }] });
  });
});

describe('planSharedSync', () => {
  const e = (address: string, comment = '', disabled = false) => ({ address, comment, disabled });
  const r = (id: string, address: string, over: Record<string, string> = {}) => ({ '.id': id, list: 'x', address, dynamic: 'false', disabled: 'false', ...over });
  const keep = { family: 'ipv4' as const, replaceOthers: false };

  it('adds, corrects and takes off only its own', () => {
    const p = planSharedSync(
      [r('*1', '192.0.2.1', { comment: 'old' }), r('*2', '192.0.2.2', { disabled: 'true' }), r('*3', '192.0.2.3'), r('*4', '192.0.2.4')],
      [e('192.0.2.1', 'new'), e('192.0.2.2'), e('192.0.2.9')], ['192.0.2.1', '192.0.2.3'], keep);
    expect(p.add.map((x) => x.address)).toEqual(['192.0.2.9']);
    expect(p.set).toEqual([{ id: '*1', address: '192.0.2.1', fields: { comment: 'new' } }, { id: '*2', address: '192.0.2.2', fields: { disabled: 'no' } }]);
    expect(p.remove).toEqual([{ id: '*3', address: '192.0.2.3' }]);
    expect(p.others).toEqual(['192.0.2.4']);
  });
  it('takes the rest off only when set to replace', () => {
    expect(planSharedSync([r('*4', '192.0.2.4')], [], [], { ...keep, replaceOthers: true }).remove).toHaveLength(1);
  });
  it('never touches dynamic entries, and says when one is in the way', () => {
    const p = planSharedSync([r('*5', '192.0.2.5', { dynamic: 'true' }), r('*6', '192.0.2.6', { dynamic: 'true' })], [e('192.0.2.5')], ['192.0.2.6'], { ...keep, replaceOthers: true });
    expect(p).toEqual({ add: [], set: [], remove: [], others: [], blocked: ['192.0.2.5'] });
  });
  it('taking a router off removes its own entries and leaves others, even when set to replace', () => {
    const p = planSharedSync([r('*1', '192.0.2.1'), r('*4', '192.0.2.4')], null, ['192.0.2.1'], { ...keep, replaceOthers: true });
    expect(p.remove.map((x) => x.address)).toEqual(['192.0.2.1']);
    expect(p.others).toEqual(['192.0.2.4']);
  });
});

it('allows the names existing lists have', () => {
  expect(sharedListNameError('Trusted_Management')).toBeNull();
  expect(sharedListNameError('Known DNS')).toBeNull();
  expect(sharedListNameError('mtm-banned')).not.toBeNull();
  expect(sharedListNameError('')).not.toBeNull();
  expect(sharedListNameError('a,b')).not.toBeNull();
});
