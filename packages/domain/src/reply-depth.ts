export type PostAnswers = { readonly no: number; readonly replyTo: readonly number[] };

const depthOf = ({ replyTo }: PostAnswers, earlier: ReadonlyMap<number, number>): number => 1 + Math.max(0, ...replyTo.map((no) => earlier.get(no) ?? 0));

/** The length of the longest `>>N` chain that ends in each post. An answer to itself, to a later post or to one not given counts for nothing. */
export const replyDepthsOf = (posts: readonly PostAnswers[]): ReadonlyMap<number, number> =>
  posts.toSorted((a, b) => a.no - b.no).reduce((depths, post) => depths.set(post.no, depthOf(post, depths)), new Map<number, number>());
