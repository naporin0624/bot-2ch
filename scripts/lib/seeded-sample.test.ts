import { describe, expect, it } from 'vitest';
import { seededSample } from './seeded-sample';

const items = Array.from({ length: 200 }, (_, index) => `post-${index}`);
const same = (item: string) => item;

describe('seededSample', () => {
  it('picks the same items for the same seed, whatever their order', () => {
    expect(seededSample(items.toReversed(), 5, 'a', same)).toEqual(seededSample(items, 5, 'a', same));
    expect(new Set(seededSample(items, 5, 'a', same)).size).toBe(5);
  });

  it('picks others for another seed', () => {
    expect(seededSample(items, 5, 'b', same)).not.toEqual(seededSample(items, 5, 'a', same));
  });

  it('keeps to the picks of earlier runs', () => {
    expect(seededSample(items, 3, 'a', same)).toEqual(['post-191', 'post-58', 'post-94']);
  });

  it('spreads over the items', () => {
    const picked = seededSample(items, 100, 'a', same).filter((item) => items.indexOf(item) < 100).length;
    expect(picked).toBeGreaterThan(30);
    expect(picked).toBeLessThan(70);
  });

  it('gives all there is when asked for more', () => {
    expect(seededSample(['x', 'y'], 5, 'a', same).toSorted()).toEqual(['x', 'y']);
  });
});
