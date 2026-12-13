import { describe, it, expect } from 'vitest';
import { toMapPoint, fromMapPoint } from './floorCoords';

describe('floor positions', () => {
  const size = { width: 1200, height: 800 };
  it('a plan position is a fraction, top left 0,0; the map draws y up', () => {
    expect(toMapPoint('image', 0, 0, size)).toEqual([800, 0]);
    expect(toMapPoint('image', 1, 1, size)).toEqual([0, 1200]);
    expect(toMapPoint('image', 0.25, 0.5, size)).toEqual([400, 300]);
  });
  it('round-trips, and a drop off the plan lands on its edge', () => {
    const [lat, lng] = toMapPoint('image', 0.3, 0.7, size);
    const back = fromMapPoint('image', lat, lng, size);
    expect(back.x).toBeCloseTo(0.3); expect(back.y).toBeCloseTo(0.7);
    expect(fromMapPoint('image', -50, 1500, size)).toEqual({ x: 1, y: 1 });
  });
  it('a satellite position is longitude and latitude', () => {
    expect(toMapPoint('satellite', -0.12, 51.5)).toEqual([51.5, -0.12]);
    expect(fromMapPoint('satellite', 51.5, -0.12)).toEqual({ x: -0.12, y: 51.5 });
    expect(fromMapPoint('satellite', 89, 190).x).toBeCloseTo(-170);
    expect(fromMapPoint('satellite', 89, 190).y).toBe(85);
  });
});
