import type { EpochMillis, PostNo, ThreadID, Trip } from './model';

// A way into a thread without a digest, made of the links between its posts and no model (docs/superpowers/plans/2026-12-27-digest-debt.md).

export const MAX_OUTLINE_QUESTIONS = 8;
export const MAX_OUTLINE_CORRECTIONS = 8;
export const MAX_OUTLINE_REPLIED = 5;
export const OUTLINE_EXCERPT_CHARS = 160;
/** One reply is an ordinary answer, not a sign that a post matters. */
const LEAST_REPLIES = 2;

export type AnswerRef = { readonly threadID: ThreadID; readonly no: PostNo };
export type OutlineQuestion = { readonly no: PostNo; readonly answeredBy: readonly AnswerRef[] };
/** `validNow`: the ends of its corrections, themselves corrected by nothing. */
export type OutlineCorrection = { readonly no: PostNo; readonly validNow: readonly PostNo[] };
export type RepliedPost = { readonly no: PostNo; readonly replies: number };

/** The links between the live posts of a thread. */
export type ThreadLinks = {
  readonly questions: readonly OutlineQuestion[];
  readonly corrections: readonly { readonly no: PostNo; readonly by: PostNo }[];
  /** Replies by others than the author. */
  readonly replied: readonly RepliedPost[];
};

type Capped<T> = { readonly items: readonly T[]; readonly omitted: number };
export type OutlineLinks = {
  readonly questions: Capped<OutlineQuestion>;
  readonly corrections: Capped<OutlineCorrection>;
  readonly mostReplied: Capped<RepliedPost>;
};

export type OutlinePost = { readonly no: PostNo; readonly author: { readonly name: string; readonly trip: Trip | null }; readonly createdAt: EpochMillis; readonly excerpt: string };
/** `posts`: each named post of the thread once, in its order; `validNow` is empty for one that nothing corrected. */
export type ThreadOutline = OutlineLinks & { readonly posts: readonly (OutlinePost & Pick<OutlineCorrection, 'validNow'>)[] };

const ascending = (a: number, b: number): number => a - b;

/** The best `max` in the order given. */
const cap = <T>(items: readonly T[], max: number): Capped<T> => ({ items: items.slice(0, max), omitted: Math.max(0, items.length - max) });

/** The newest `max`, oldest first. */
const newest = <T extends { readonly no: PostNo }>(items: readonly T[], max: number): Capped<T> => {
  const { items: kept, omitted } = cap(
    items.toSorted((a, b) => b.no - a.no),
    max,
  );
  return { items: kept.toReversed(), omitted };
};

/** A post corrects earlier ones only, so walking them from the last finds the ends of every later one first. */
const endsOf = (corrections: ThreadLinks['corrections']): ReadonlyMap<PostNo, readonly PostNo[]> =>
  [...new Set(corrections.map(({ no }) => no))]
    .toSorted((a, b) => b - a)
    .reduce<ReadonlyMap<PostNo, readonly PostNo[]>>((ends, no) => {
      const last = corrections.filter((correction) => correction.no === no).flatMap(({ by }) => ends.get(by) ?? [by]);
      return new Map([...ends, [no, [...new Set(last)].toSorted(ascending)]]);
    }, new Map());

/** A corrected correction is left out: the post it corrected leads to the same end. */
const resolveCorrections = (corrections: ThreadLinks['corrections']): readonly OutlineCorrection[] => {
  const correcting = new Set(corrections.map(({ by }) => by));
  return [...endsOf(corrections)].filter(([no]) => !correcting.has(no)).map(([no, validNow]) => ({ no, validNow }));
};

export const outlineLinksOf = ({ questions, corrections, replied }: ThreadLinks): OutlineLinks => ({
  questions: newest(questions, MAX_OUTLINE_QUESTIONS),
  corrections: newest(resolveCorrections(corrections), MAX_OUTLINE_CORRECTIONS),
  mostReplied: cap(
    replied.filter(({ replies }) => replies >= LEAST_REPLIES).toSorted((a, b) => b.replies - a.replies || a.no - b.no),
    MAX_OUTLINE_REPLIED,
  ),
});

/** Tells of each post whether it was corrected: `corrections` leaves out old ones, and those a later one leads past. */
export const markCorrected = (corrections: ThreadLinks['corrections'], posts: readonly OutlinePost[]): ThreadOutline['posts'] => {
  const ends = endsOf(corrections);
  return posts.map((post) => ({ ...post, validNow: ends.get(post.no) ?? [] }));
};

/** The posts an outline shows the start of: the first one, and those it names; of several answers or corrections, the last. */
export const outlinePostNos = (threadID: ThreadID, { questions, corrections, mostReplied }: OutlineLinks): readonly PostNo[] => {
  const answers = questions.items.flatMap(({ answeredBy }) => answeredBy.filter((answer) => answer.threadID === threadID).slice(-1));
  const nos = [1 as PostNo, ...[...questions.items, ...answers, ...mostReplied.items].map(({ no }) => no), ...corrections.items.flatMap(({ validNow }) => validNow.slice(-1))];
  return [...new Set(nos)].toSorted(ascending);
};
