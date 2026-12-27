// Which posts of a thread say nearly the same, so that a search can show them as one hit.

const WORDS_WITH_DIGITS = /[A-Za-z0-9_-]*\p{N}[A-Za-z0-9_-]*/gu;
const NOT_LETTERS = /[^\p{L}\p{M}]/gu;

/** An excerpt without its numbers, dates, ids, signs and spaces: near-identical posts have the same one. */
export const skeletonOf = (excerpt: string): string => excerpt.replace(WORDS_WITH_DIGITS, '').replace(NOT_LETTERS, '');

/** With fewer letters than this, the numbers may be the point of a post ("at most 40", "at most 35"). */
export const MIN_SIMILAR_LETTERS = 20;

/** The same for near-identical posts of one thread; undefined for a post that is like no other. */
export const similarityKeyOf = ({ threadID, excerpt }: { readonly threadID: string; readonly excerpt: string }): string | undefined => {
  const skeleton = skeletonOf(excerpt);
  return Array.from(skeleton).length < MIN_SIMILAR_LETTERS ? undefined : `${threadID}:${skeleton}`;
};

export type Folded<T> = { readonly first: T; readonly others: readonly T[] };

/** The items by kind, each kind at the place of its first item; an item without a kind stands alone. */
export const foldBy = <T>(items: readonly T[], kindOf: (item: T) => string | undefined): readonly Folded<T>[] => {
  const kinds = items.map((item, index) => kindOf(item) ?? index);
  return items.flatMap((first, at) => (kinds.indexOf(kinds[at] ?? at) === at ? [{ first, others: items.filter((_, index) => index > at && kinds[index] === kinds[at]) }] : []));
};
