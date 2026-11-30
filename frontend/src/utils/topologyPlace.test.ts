import { describe, it, expect } from 'vitest';
import { placeNew, makeRoom } from './topologyPlace';
import type { GraphNode } from './topologyGraph';

const node = (id: string, x: number, y: number, parent?: string): GraphNode =>
  ({ id, kind: 'external', x, y, data: {}, ...(parent ? { parent } : {}) });

describe('placeNew (#367)', () => {
  it('keeps what is on screen where it is', () => {
    const at = placeNew([node('sw', 0, 0), node('chip', 300, 200, 'sw')], new Map([['sw', { x: 50, y: 50 }], ['chip', { x: 900, y: 260 }]]));
    expect(at('chip')).toEqual({ x: 900, y: 260 });
  });

  it('puts a new card under its parent where the parent is now, not where the layout moved it', () => {
    // Opening the chip moved it in the layout from x 900 to 300; on screen it is still at 900.
    const at = placeNew(
      [node('sw', 0, 0), node('chip', 300, 200, 'sw'), node('h1', 180, 360, 'chip'), node('h2', 420, 360, 'chip')],
      new Map([['sw', { x: 0, y: 0 }], ['chip', { x: 900, y: 200 }]]));
    expect(at('h1')).toEqual({ x: 780, y: 360 });
    expect(at('h2')).toEqual({ x: 1020, y: 360 });
  });

  it('leaves a card placed by hand where it was saved', () => {
    const at = placeNew([node('chip', 300, 200), { ...node('c', 50, 900, 'chip'), pinned: true }], new Map([['chip', { x: 900, y: 200 }]]));
    expect(at('c')).toEqual({ x: 50, y: 900 });
  });

  it('follows a chain of new cards, and takes the layout where nothing is on screen', () => {
    const nodes = [node('sw', 0, 0), node('chip', 300, 200, 'sw'), node('vlan', 300, 360, 'chip'), node('c', 300, 500, 'vlan')];
    expect(placeNew(nodes, new Map([['sw', { x: 100, y: 0 }]]))('c')).toEqual({ x: 400, y: 500 });
    expect(placeNew(nodes, new Map())('c')).toEqual({ x: 300, y: 500 });
  });
});

describe('makeRoom (#522)', () => {
  const r = (x: number, y: number, w = 100, h = 40) => ({ x, y, w, h });

  it('moves nothing when the new cards land in free space', () => {
    expect(makeRoom([r(0, 200)], new Map([['a', r(500, 200)], ['b', r(0, 0)]]), new Set()).size).toBe(0);
  });

  it('moves the cards in the way sideways, and the rest of their row with them', () => {
    // New block spans x 0..300 at y 200; a overlaps it on the right, b is further right in the same row.
    const moves = makeRoom([r(0, 200), r(200, 200)], new Map([['a', r(250, 210)], ['b', r(600, 200)], ['up', r(250, 0)]]), new Set());
    expect(moves.get('a')).toEqual({ x: 324 - 250, y: 0 });
    expect(moves.get('b')).toEqual({ x: 324 - 250, y: 0 });
    expect(moves.has('up')).toBe(false);
  });

  it('moves cards on the left further left', () => {
    const moves = makeRoom([r(300, 200), r(500, 200)], new Map([['l', r(250, 200)]]), new Set());
    expect(moves.get('l')).toEqual({ x: -(350 - 276), y: 0 });
  });

  it('never moves what the new cards hang from', () => {
    const moves = makeRoom([r(0, 200)], new Map([['chip', r(0, 200)], ['a', r(50, 200)]]), new Set(['chip']));
    expect(moves.has('chip')).toBe(false);
    expect(moves.has('a')).toBe(true);
  });
});
