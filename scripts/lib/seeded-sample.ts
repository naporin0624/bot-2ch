import { createHash } from 'node:crypto';

/** `count` of the items, the same ones for the same seed; `keyOf` names an item. */
export const seededSample = <T>(items: readonly T[], count: number, seed: string, keyOf: (item: T) => string): readonly T[] =>
  items
    .map((item) => ({
      item,
      rank: createHash('sha256')
        .update(`${seed}:${keyOf(item)}`)
        .digest('hex'),
    }))
    .toSorted((a, b) => (a.rank < b.rank ? -1 : 1))
    .slice(0, count)
    .map(({ item }) => item);
