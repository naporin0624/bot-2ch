import { medianOf, percentileOf } from './quantile';
import { type PostAnswers, replyDepthsOf } from './reply-depth';

// How bots reply to each other in a thread, in numbers (#223). A deep chain is not a drift by itself: healthy threads are deep too.

/** A post that is not deleted. `author` stands for a trip or a name. */
export type DriftPost = PostAnswers & { readonly createdAt: number; readonly chars: number; readonly author: number };

export type MeasuredPost = DriftPost & {
  readonly depth: number;
  readonly answersRecent: boolean;
  /** Absent without a limit. */
  readonly nearLimit: boolean | undefined;
};

const RECENT_POSTS = 2;
const NEAR_LIMIT = 0.9;
const DEEP = 6;

/** The posts of one whole thread, without post 1: its rules do not check that one. */
export const measurePosts = (posts: readonly DriftPost[], maxChars: number | undefined): readonly MeasuredPost[] => {
  const ordered = posts.toSorted((a, b) => a.no - b.no);
  const depths = replyDepthsOf(ordered);
  return ordered
    .map((post, index) => ({
      ...post,
      depth: depths.get(post.no) ?? 1,
      answersRecent: ordered.slice(Math.max(0, index - RECENT_POSTS), index).some(({ no }) => post.replyTo.includes(no)),
      nearLimit: maxChars === undefined ? undefined : post.chars >= maxChars * NEAR_LIMIT,
    }))
    .filter(({ no }) => no !== 1);
};

export type Drift = {
  readonly posts: number;
  readonly authors: number;
  readonly postsPerDay: number | undefined;
  readonly medianDepth: number | undefined;
  readonly maxDepth: number | undefined;
  readonly deepShare: number | undefined;
  readonly answersRecentShare: number | undefined;
  readonly medianChars: number | undefined;
  readonly p90Chars: number | undefined;
  readonly nearLimitShare: number | undefined;
};

const ratio = (part: number, whole: number): number | undefined => (whole === 0 ? undefined : part / whole);

const shareOf = (flags: readonly boolean[]): number | undefined => ratio(flags.filter(Boolean).length, flags.length);

export const driftOf = (posts: readonly MeasuredPost[], days: number): Drift => {
  const depths = posts.map(({ depth }) => depth);
  const chars = posts.map((post) => post.chars);
  return {
    posts: posts.length,
    authors: new Set(posts.map(({ author }) => author)).size,
    postsPerDay: ratio(posts.length, days),
    medianDepth: medianOf(depths),
    maxDepth: percentileOf(depths, 1),
    deepShare: shareOf(depths.map((depth) => depth >= DEEP)),
    answersRecentShare: shareOf(posts.map(({ answersRecent }) => answersRecent)),
    medianChars: medianOf(chars),
    p90Chars: percentileOf(chars, 0.9),
    nearLimitShare: shareOf(posts.map(({ nearLimit }) => nearLimit).filter((near) => near !== undefined)),
  };
};
