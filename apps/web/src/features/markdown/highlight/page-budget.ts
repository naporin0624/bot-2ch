import { MAX_POST_CHARS } from './budget';

// The post cap alone does not bound an SSR request: a thread page renders up to 50 posts. Each fetched page folds
// this budget over its posts in order, so a post's allowance depends only on the posts before it in its page and
// does not change when new posts are appended (SSR and hydration see the same pages).

/** Highlighted characters one page of posts may spend (~3 posts at the post cap; 6 blocks at ~32 ms each at the measured worst). */
export const MAX_PAGE_CHARS = 24_000;

const FENCE_RUN = /`{3}|~{3}/;

/** An upper bound on the characters a body can highlight: fenced code only starts after a fence run. */
export const codeCharsBound = (markdown: string): number => {
  const at = markdown.search(FENCE_RUN);
  return at < 0 ? 0 : markdown.length - at;
};

type Fold = { readonly allowances: readonly number[]; readonly charsLeft: number };

/** Each post's highlight allowance (its starting post budget), in page order, from each post's codeCharsBound. */
export const pageAllowances = (codeBounds: readonly number[]): readonly number[] =>
  codeBounds.reduce<Fold>(
    (acc, codeBound) => {
      const allowance = Math.min(MAX_POST_CHARS, acc.charsLeft);
      return { allowances: [...acc.allowances, allowance], charsLeft: acc.charsLeft - Math.min(allowance, codeBound) };
    },
    { allowances: [], charsLeft: MAX_PAGE_CHARS },
  ).allowances;
