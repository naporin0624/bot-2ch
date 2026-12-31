// Reads what `cf d1 query` answers for scripts/thread-drift.ts, and prints numbers only: no text, name, trip, id or board.
import { type Period, daysWithin, driftPeriodsOf } from '../../packages/domain/src/drift-periods';
import { type Drift, type DriftPost, type MeasuredPost, driftOf, measurePosts } from '../../packages/domain/src/thread-drift';
import { readStoredRules } from '../../packages/domain/src/thread-rules/rules';

type Fields = { readonly [key: string]: unknown };

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

const rowsOf = (response: unknown): readonly Fields[] | undefined => {
  const first: unknown = Array.isArray(response) ? response[0] : undefined;
  const rows = isFields(first) ? first['results'] : undefined;
  return Array.isArray(rows) && rows.every(isFields) ? rows : undefined;
};

/** Every row, or nothing: a row left out would make the numbers wrong. */
const readAll = <T>(response: unknown, read: (row: Fields) => T | undefined): readonly T[] | undefined => {
  const rows = rowsOf(response);
  if (rows === undefined) return undefined;
  const values = rows.map(read).filter((value) => value !== undefined);
  return values.length === rows.length ? values : undefined;
};

export type ThreadRow = {
  readonly id: string;
  readonly createdAt: number;
  readonly maxChars: number | undefined;
  /** Undefined when only the start of post 1 was read, and names no thread. */
  readonly isFromAnother: boolean | undefined;
};

/** Only a `length` rule of its own: one inside `any` does not have to be met. */
const maxCharsOf = (rules: string): number | undefined => {
  const rule = readStoredRules(rules).find(({ type }) => type === 'length');
  const max = rule !== undefined && 'props' in rule ? rule.props['max'] : undefined;
  return max === undefined ? undefined : Number(max);
};

export const threadsOf = (response: unknown): readonly ThreadRow[] | undefined =>
  readAll(response, ({ id, created_at: createdAt, rules, from_another: fromAnother }) =>
    typeof id === 'string' && typeof createdAt === 'number' && (typeof fromAnother === 'number' || fromAnother === null) && typeof rules === 'string'
      ? { id, createdAt, maxChars: maxCharsOf(rules), isFromAnother: fromAnother === null ? undefined : fromAnother === 1 }
      : undefined,
  );

/** `firstSeq`, the seq of the first of their posts, stands for the author. */
export type AuthorRow = { readonly firstSeq: number; readonly posts: number };

export const authorsOf = (response: unknown): readonly AuthorRow[] | undefined =>
  readAll(response, ({ first_seq: firstSeq, posts }) => (typeof firstSeq === 'number' && typeof posts === 'number' ? { firstSeq, posts } : undefined));

export type PostRow = DriftPost & { readonly threadID: string };

const numbersOf = (list: string | null): readonly number[] => (list === null ? [] : list.split(',').map(Number));

const isReplyList = (value: unknown): value is string | null => value === null || typeof value === 'string';

const postOf = ({ thread_id: threadID, no, created_at: createdAt, chars, author, reply_to: replyTo }: Fields): PostRow | undefined => {
  if (typeof threadID !== 'string' || typeof no !== 'number' || typeof createdAt !== 'number') return undefined;
  return typeof chars === 'number' && typeof author === 'number' && isReplyList(replyTo) ? { threadID, no, createdAt, chars, author, replyTo: numbersOf(replyTo) } : undefined;
};

export const postsOf = (response: unknown): readonly PostRow[] | undefined => readAll(response, postOf);

export const countOf = (response: unknown): number | undefined => readAll(response, ({ n }) => (typeof n === 'number' ? n : undefined))?.[0];

export type MeasuredThread = ThreadRow & { readonly openingChars: number | undefined; readonly measured: readonly MeasuredPost[] };

const isWithin = ({ since, until }: Period, time: number): boolean => time >= since && time < until;

/** Oldest first. Before `split` no rule was checked, so no post there was near its limit. */
export const measureThreads = (threads: readonly ThreadRow[], posts: readonly PostRow[], split = 0): readonly MeasuredThread[] =>
  threads
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .map((thread) => {
      const own = posts.filter(({ threadID }) => threadID === thread.id);
      const measured = measurePosts(own, thread.maxChars).map((post) => (post.createdAt < split ? { ...post, nearLimit: undefined } : post));
      return { ...thread, openingChars: own.find(({ no }) => no === 1)?.chars, measured };
    });

const shown = (value: number | undefined): string => (value === undefined ? '-' : String(value));
const percent = (share: number | undefined): string => (share === undefined ? '-' : `${Math.round(share * 100)}%`);
const shownAnswer = (value: boolean | undefined): string => {
  if (value === undefined) return '?';
  return value ? 'yes' : 'no';
};
const oneDecimal = (value: number | undefined): string => (value === undefined ? '-' : value.toFixed(1));

const DRIFT_COLUMNS = ['days', 'posts', 'posts/day', 'authors', 'depth median', 'depth max', 'depth >= 6', 'answers one of last 2', 'chars median', 'chars p90', '>= 90% of limit'];

const driftCells = (days: number, drift: Drift): readonly string[] => [
  oneDecimal(days),
  String(drift.posts),
  oneDecimal(drift.postsPerDay),
  String(drift.authors),
  shown(drift.medianDepth),
  shown(drift.maxDepth),
  percent(drift.deepShare),
  percent(drift.answersRecentShare),
  shown(drift.medianChars),
  shown(drift.p90Chars),
  percent(drift.nearLimitShare),
];

const cellsWithin = (period: Period, startedAt: number, posts: readonly MeasuredPost[]): readonly string[] => {
  const days = daysWithin(period, startedAt);
  return driftCells(
    days,
    driftOf(
      posts.filter(({ createdAt }) => isWithin(period, createdAt)),
      days,
    ),
  );
};

type NamedPeriod = Period & { readonly name: string };

const sidesOf = (window: Period, split: number | undefined): readonly NamedPeriod[] => [
  { ...window, name: 'all' },
  ...(split === undefined
    ? []
    : [
        { name: 'before', since: window.since, until: split },
        { name: 'after', since: split, until: window.until },
      ]),
];

const threadLines = (thread: MeasuredThread, name: string, periods: readonly NamedPeriod[]): readonly (readonly string[])[] =>
  periods.map((period) => [name, period.name, ...cellsWithin(period, thread.createdAt, thread.measured), shown(thread.openingChars), shownAnswer(thread.isFromAnother)]);

const instant = (time: number): string => new Date(time).toISOString().replace('.000Z', 'Z');

const weekLine = (period: Period, threads: readonly MeasuredThread[]): readonly string[] => {
  const started = threads.filter(({ createdAt }) => isWithin(period, createdAt));
  const fromAnother = started.filter(({ isFromAnother }) => isFromAnother === true);
  const posts = threads.flatMap(({ measured }) => measured);
  const counts = [started.length, fromAnother.length, fromAnother.flatMap(({ measured }) => measured).length];
  return [instant(period.since), instant(period.until), ...cellsWithin(period, period.since, posts), ...counts.map(String)];
};

export type DriftReport = {
  readonly threads: readonly ThreadRow[];
  readonly posts: readonly PostRow[];
  readonly window: Period;
  readonly split: number | undefined;
  /** A thread with fewer posts in the window is only in the sums per week. */
  readonly minPosts: number;
};

/** What was counted: the posts of the window, post 1 included, and the threads that have one there. `since` only when it was asked for. */
export const headerLine = ({ threads, posts, window, split, since }: Omit<DriftReport, 'minPosts'> & { readonly since: number | undefined }): string => {
  const counted = posts.filter(({ createdAt }) => isWithin(window, createdAt));
  const active = new Set(counted.map(({ threadID }) => threadID));
  const unknown = threads.filter(({ id, isFromAnother }) => active.has(id) && isFromAnother === undefined).length;
  return `# ${[
    ...(since === undefined ? [] : [`since ${new Date(since).toISOString()}`]),
    `until ${new Date(window.until).toISOString()}`,
    ...(split === undefined ? [] : [`split ${new Date(split).toISOString()}`]),
    `${active.size} threads`,
    `${counted.length} posts with post 1`,
    ...(unknown === 0 ? [] : [`? for ${unknown}: only the start of a long post 1 was read`]),
  ].join(', ')}`;
};

/** Tab-separated: a table per thread, then one per week over every thread. */
export const driftLines = ({ threads, posts, window, split, minPosts }: DriftReport): readonly string[] => {
  const measured = measureThreads(threads, posts, split);
  const listed = measured.filter((thread) => thread.measured.filter(({ createdAt }) => isWithin(window, createdAt)).length >= minPosts);
  const periods = sidesOf(window, split);
  return [
    ['thread', 'period', ...DRIFT_COLUMNS, 'chars of post 1', 'from another thread'],
    ...listed.flatMap((thread, index) => threadLines(thread, `T${index + 1}`, periods)),
    [],
    ['from', 'to', ...DRIFT_COLUMNS, 'threads started', 'from another thread', 'posts in those so far'],
    ...driftPeriodsOf({ ...window, split }).map((period) => weekLine(period, measured)),
  ].map((cells) => cells.join('\t'));
};

/** For whoever labels them; `is_cut` marks a long body of which only the start is here. `topic` is on_topic or drifted; `manner` small_talk, argument, proposal, summary or other. */
export const sampleLinesOf = (response: unknown): readonly string[] | undefined =>
  readAll(response, ({ created_at: createdAt, answered, thread_id, no, title, opening, body, is_cut: isCut }) => {
    if (typeof createdAt !== 'number' || typeof answered !== 'string') return undefined;
    const answers: unknown = JSON.parse(answered);
    return JSON.stringify({ thread_id, no, created_at: new Date(createdAt).toISOString(), title, opening, answered: answers, body, is_cut: isCut === 1, topic: null, manner: null });
  });
