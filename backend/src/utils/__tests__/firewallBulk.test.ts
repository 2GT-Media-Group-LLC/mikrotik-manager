import { parseBulkRequest, planBulk, simulateMoves, type BulkRequest } from '../firewallBulk';

const rule = (id: string, extra: Record<string, string> = {}) => ({ '.id': id, chain: 'forward', action: 'accept', ...extra });
const RULES = [
  rule('*0', { dynamic: 'true', action: 'passthrough' }),
  rule('*1'),
  rule('*2', { disabled: 'true' }),
  rule('*3', { comment: 'old' }),
  rule('*4'),
  rule('*5'),
];
const plan = (req: Partial<BulkRequest>) => {
  const p = planBulk(RULES, { ids: [], action: 'enable', ...req } as BulkRequest);
  if ('error' in p) throw new Error(p.error);
  return p;
};
const order = (p: ReturnType<typeof plan>) => simulateMoves(
  RULES.map((r) => r['.id']),
  p.steps.map((s) => s.id),
  p.steps[0]?.op === 'move' ? p.steps[0].destination : undefined,
);

describe('parseBulkRequest', () => {
  it('takes a valid request and drops repeated ids', () => {
    expect(parseBulkRequest({ ids: ['*1', '*1', '*2'], action: 'disable' })).toEqual({ ids: ['*1', '*2'], action: 'disable' });
  });
  it('refuses what it cannot run', () => {
    expect(parseBulkRequest({ ids: [], action: 'disable' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['1'], action: 'disable' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['*1'], action: 'rename' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['*1'], action: 'move' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['*1'], action: 'move', position: 'before' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['*1'], action: 'move', position: 'before', destination: '*1' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['*1'], action: 'comment' })).toHaveProperty('error');
    expect(parseBulkRequest({ ids: ['*1'], action: 'comment', comment: 'x'.repeat(256) })).toHaveProperty('error');
  });
  it('trims a comment, and an empty one clears', () => {
    expect(parseBulkRequest({ ids: ['*1'], action: 'comment', comment: '  web  ' })).toMatchObject({ comment: 'web' });
    expect(parseBulkRequest({ ids: ['*1'], action: 'comment', comment: '' })).toMatchObject({ comment: '' });
  });
});

describe('planBulk', () => {
  it('refuses rules that are gone, and dynamic ones', () => {
    expect(planBulk(RULES, { ids: ['*1', '*9'], action: 'disable' })).toEqual({ error: expect.stringMatching(/no longer on the device/) });
    expect(planBulk(RULES, { ids: ['*0'], action: 'disable' })).toEqual({ error: expect.stringMatching(/Dynamic/) });
  });

  it('only touches rules not already that way', () => {
    const p = plan({ ids: ['*1', '*2', '*4'], action: 'disable' });
    expect(p.steps).toEqual([
      { op: 'set', id: '*1', fields: { disabled: 'yes' } },
      { op: 'set', id: '*4', fields: { disabled: 'yes' } },
    ]);
    expect(p.summary).toBe('Disable 2 firewall rules');
    expect(p.done).toBe('Disabled 2 firewall rules');
    expect(plan({ ids: ['*2'], action: 'enable' }).steps).toEqual([{ op: 'set', id: '*2', fields: { disabled: 'no' } }]);
    expect(plan({ ids: ['*1'], action: 'enable' }).steps).toEqual([]);
  });

  it('deletes in device order and plans it for Change Guard', () => {
    const p = plan({ ids: ['*4', '*1'], action: 'delete' });
    expect(p.steps.map((s) => s.id)).toEqual(['*1', '*4']);
    expect(p.changes).toEqual([{ kind: 'firewall.remove', ruleId: '*1' }, { kind: 'firewall.remove', ruleId: '*4' }]);
  });

  it('sets or clears a comment', () => {
    expect(plan({ ids: ['*1', '*3'], action: 'comment', comment: 'old' }).steps).toEqual([{ op: 'set', id: '*1', fields: { comment: 'old' } }]);
    const cleared = plan({ ids: ['*1', '*3'], action: 'comment', comment: '' });
    expect(cleared.steps).toEqual([{ op: 'set', id: '*3', fields: { comment: '' } }]);
    expect(cleared.summary).toBe('Clear the comment on 1 firewall rule');
  });

  it('moves a block to the top, below the dynamic rules, keeping its order', () => {
    const p = plan({ ids: ['*5', '*3'], action: 'move', position: 'top' });
    expect(p.steps).toEqual([{ op: 'move', id: '*3', destination: '*1' }, { op: 'move', id: '*5', destination: '*1' }]);
    expect(order(p)).toEqual(['*0', '*3', '*5', '*1', '*2', '*4']);
    expect(p.changes[0]).toEqual({ kind: 'firewall.move', ruleId: '*3', destination: '*1' });
  });

  it('moves a block to the bottom', () => {
    const p = plan({ ids: ['*1', '*3'], action: 'move', position: 'bottom' });
    expect(p.steps.every((s) => s.op === 'move' && !('destination' in s))).toBe(true);
    expect(order(p)).toEqual(['*0', '*2', '*4', '*5', '*1', '*3']);
    expect(p.summary).toBe('Move 2 firewall rules to the bottom');
  });

  it('moves a block before a chosen rule', () => {
    const p = plan({ ids: ['*1', '*5'], action: 'move', position: 'before', destination: '*4' });
    expect(order(p)).toEqual(['*0', '*2', '*3', '*1', '*5', '*4']);
    expect(p.summary).toBe('Move 2 firewall rules before rule 5');
  });

  it('does nothing when the rules are already there', () => {
    expect(plan({ ids: ['*1', '*2'], action: 'move', position: 'top' }).steps).toEqual([]);
    expect(plan({ ids: ['*4', '*5'], action: 'move', position: 'bottom' }).steps).toEqual([]);
    expect(plan({ ids: ['*1', '*2', '*3', '*4', '*5'], action: 'move', position: 'top' }).steps).toEqual([]);
  });

  it('refuses to place rules before a dynamic rule', () => {
    expect(planBulk(RULES, { ids: ['*3'], action: 'move', position: 'before', destination: '*0' }))
      .toEqual({ error: expect.stringMatching(/dynamic/) });
  });

  it('names IPv6 rules as such', () => {
    const p = planBulk(RULES, { ids: ['*1'], action: 'delete' }, 'ipv6');
    expect('error' in p ? '' : p.summary).toBe('Delete 1 IPv6 firewall rule');
  });
});
