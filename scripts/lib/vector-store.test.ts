import { describe, expect, it } from 'vitest';
import { createVectorStore } from './vector-store';

const store = () => {
  const made = createVectorStore();
  made.upsert([
    { id: 'east', values: [1, 0], metadata: { board: 'dev', at: 10 } },
    { id: 'north', values: [0, 1], metadata: { board: 'dev', at: 20 } },
    { id: 'between', values: [1, 1], metadata: { board: 'chat', at: 30 } },
    { id: 'text', values: [-1, 1], metadata: { board: 'chat', at: '15' } },
    { id: 'bare', values: [-1, 0] },
  ]);
  return made;
};
const idsOf = (found: readonly { readonly id: string }[]) => found.map(({ id }) => id);

describe('the stand-in for Vectorize', () => {
  it('answers the nearest first, as many as asked for', () => {
    expect(store().query({ vector: [2, 0], topK: 2 })).toEqual([
      { id: 'east', score: 1 },
      { id: 'between', score: expect.closeTo(Math.SQRT1_2) },
    ]);
    expect(idsOf(store().query({ vector: [0, 3], topK: 9 }))).toEqual(['north', 'between', 'text', 'east', 'bare']);
  });

  it('keeps the vectors that pass every condition', () => {
    const ask = (filter: Record<string, Record<string, string | number | readonly string[]>>) => idsOf(store().query({ vector: [1, 0], topK: 9, filter }));

    expect(ask({ board: { $eq: 'dev' } })).toEqual(['east', 'north']);
    expect(ask({ at: { $gte: 20 } })).toEqual(['between', 'north']);
    expect(ask({ at: { $gte: 12 } })).toEqual(['between', 'north']);
    expect(ask({ at: { $lt: 20 } })).toEqual(['east']);
    expect(ask({ at: { $gte: 10, $lt: 20 }, board: { $eq: 'dev' } })).toEqual(['east']);
    expect(ask({ board: { $nin: ['dev'] } })).toEqual(['between', 'text', 'bare']);
    expect(ask({ board: { $nin: ['dev', 'chat'] } })).toEqual(['bare']);
    expect(ask({ board: { $nin: 'dev' } })).toEqual([]);
    expect(ask({ board: { $gte: 1 } })).toEqual([]);
    expect(ask({ board: { $lt: 1 } })).toEqual([]);
    expect(ask({ at: { $gte: '1' } })).toEqual([]);
    expect(ask({ at: { $lt: '99' } })).toEqual([]);
  });

  it('refuses an operator it does not model', () => {
    expect(() => store().query({ vector: [1, 0], topK: 1, filter: { board: { $in: ['x'] } } })).toThrow('does not know $in');
  });

  it('replaces a vector of the same id and forgets a removed one', () => {
    const made = store();
    made.upsert([{ id: 'east', values: [-1, 0] }]);
    made.remove(['bare', 'never']);

    expect(made.size()).toBe(4);
    expect(idsOf(made.query({ vector: [1, 0], topK: 9 }))).toEqual(['between', 'north', 'text', 'east']);
  });
});
