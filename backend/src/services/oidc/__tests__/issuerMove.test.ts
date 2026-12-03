import { planIssuerMove } from '../issuerMove';

describe('planIssuerMove (#559)', () => {
  it('moves every account whose subject is free under the new issuer, and names the rest', () => {
    const from = [
      { id: 1, username: 'rich', subject: 'a1' },
      { id: 2, username: 'ron', subject: 'b2' },
    ];
    const atNew = [{ id: 9, username: 'ron-2', subject: 'b2' }, { id: 8, username: 'other', subject: 'zz' }];
    expect(planIssuerMove(from, atNew)).toEqual({
      move: [{ id: 1, username: 'rich', subject: 'a1' }],
      conflicts: [{ username: 'ron', existing: 'ron-2' }],
    });
    expect(planIssuerMove(from, []).move).toHaveLength(2);
  });
});
