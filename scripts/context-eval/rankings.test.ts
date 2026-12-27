import { describe, expect, it } from 'vitest';
import type { Entry } from './embedded-texts';
import { rankAll, signTest } from './rankings';

describe('signTest', () => {
  it.each([
    [9, 0, 0.0039],
    [5, 1, 0.2188],
    [1, 1, 1],
    [0, 0, 1],
  ])('%i better, %i worse', (better, worse, p) => {
    expect(signTest(better, worse)).toBeCloseTo(p, 4);
    expect(signTest(worse, better)).toBeCloseTo(p, 4);
  });
});

describe('rankAll', () => {
  const entry = (id: string, text: string): Entry => ({ id, board: 'B', title: 'T', text, answered: undefined });
  const vectors: Readonly<Record<string, readonly number[]>> = { ask: [1, 0], near: [1, 0.1], 'T\nnear': [0, 1], same: [1, 0.1], 'T\nsame': [1, 0], far: [0, 1], 'T\nfar': [0, 1] };
  const vectorOf = (text: string): readonly number[] => vectors[text] ?? [0, 1];

  it('counts a tie against the wanted post, and takes the nearer of two vectors', () => {
    const [row] = rankAll([entry('t#1', 'near'), entry('t#2', 'same'), entry('t#3', 'far')], [{ group: 'g', query: 'ask', wanted: ['t#1'] }], vectorOf);
    expect(row?.ranks).toMatchObject({ bare: 2, title: 3, 'bare and title-reply': 2 });
  });

  it('is content with one of several wanted posts', () => {
    const [row] = rankAll([entry('t#1', 'near'), entry('t#2', 'far')], [{ group: 'g', query: 'ask', wanted: ['t#1', 't#2'] }], vectorOf);
    expect(row?.ranks.bare).toBe(1);
  });
});
