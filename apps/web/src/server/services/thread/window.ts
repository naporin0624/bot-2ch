import { ValidationError } from '@bot-2ch/domain/errors';
import { MAX_PAGE_BODY_CHARS, MAX_POSTS_PER_THREAD, servesWholeBody } from '@bot-2ch/domain/limits';
import type { BoardSlug, PostNo, Trip } from '@bot-2ch/domain/model';
import { POSTS_PAGE } from '@bot-2ch/domain/read-params';
import type { SortOrder } from '@bot-2ch/domain/read-params';
import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { BoardChanges, Poster, ThreadUpdate } from '../types';
import type { ChangeRow, MentionRow, OrderedRange, PostRange, PostRecord } from '../../repositories/ports';
import type { PostWindow } from '../types';

export const DEFAULT_WINDOW_POSTS = POSTS_PAGE.default;
export const MAX_WINDOW_POSTS = POSTS_PAGE.max;

/** read_thread / the UI's window → a closed range of post numbers read from one end. */
export const toRange = (window: PostWindow, requested: number | undefined): PostRange => {
  const limit = Math.min(requested ?? DEFAULT_WINDOW_POSTS, MAX_WINDOW_POSTS);
  switch (window.kind) {
    case 'after':
      return { from: (window.after ?? 0) + 1, to: window.until ?? MAX_POSTS_PER_THREAD, limit, fromEnd: false };
    case 'before':
      return { from: 1, to: window.before - 1, limit, fromEnd: true };
    case 'around':
      return { from: Math.max(1, window.around - Math.floor(limit / 2)), to: MAX_POSTS_PER_THREAD, limit, fromEnd: false };
    case 'tail':
      return { from: 1, to: MAX_POSTS_PER_THREAD, limit, fromEnd: true };
    default: {
      const _exhaustive: never = window;
      return _exhaustive;
    }
  }
};

const forwardOnly = new ValidationError([{ path: 'order', message: 'order desc pages backwards: use before_no (after_no / after / until read forwards)' }]);

/** desc reads the same windows newest first; with no window it starts at the newest post, and after / until are rejected. */
const planDescending = (window: PostWindow, range: PostRange): Result<OrderedRange, ValidationError> => {
  switch (window.kind) {
    case 'after':
      return window.after === undefined && window.until === undefined ? ok({ ...range, fromEnd: true, order: 'desc' }) : err(forwardOnly);
    case 'before':
    case 'around':
    case 'tail':
      return ok({ ...range, order: 'desc' });
    default: {
      const _exhaustive: never = window;
      return _exhaustive;
    }
  }
};

/** read_thread's window and order → the range to read, or why the combination is contradictory. */
export const planRead = (window: PostWindow, order: SortOrder, requested: number | undefined): Result<OrderedRange, ValidationError> => {
  const range = toRange(window, requested);
  switch (order) {
    case 'asc':
      return ok({ ...range, order });
    case 'desc':
      return planDescending(window, range);
    default: {
      const _exhaustive: never = order;
      return _exhaustive;
    }
  }
};

type BodyPlan = { readonly whole: readonly PostNo[]; readonly left: number };

/** Which posts come back whole: in reading order, each body servesWholeBody allows that still fits MAX_PAGE_BODY_CHARS. */
export const planBodies = (records: readonly PostRecord[], maxChars: number): ReadonlySet<PostNo> => {
  const plan = records.reduce<BodyPlan>(
    ({ whole, left }, { no, state }) =>
      state.kind === 'visible' && servesWholeBody(state, maxChars) && state.bodyChars <= left ? { whole: [...whole, no], left: left - state.bodyChars } : { whole, left },
    { whole: [], left: MAX_PAGE_BODY_CHARS },
  );
  return new Set(plan.whole);
};

const ascendingNos = (records: readonly PostRecord[]): readonly PostNo[] => records.map((record) => record.no).toSorted((a, b) => a - b);

/** Continue after the highest post read while the thread has more. */
export const nextAfterOf = (records: readonly PostRecord[], postCount: number): PostNo | null => {
  const highest = ascendingNos(records).at(-1);
  return highest !== undefined && highest < postCount ? highest : null;
};

/** Continue before the lowest post read while there are earlier ones. */
export const nextBeforeOf = (records: readonly PostRecord[]): PostNo | null => {
  const [lowest] = ascendingNos(records);
  return lowest !== undefined && lowest > 1 ? lowest : null;
};

export const MAX_POSTERS = 8;

/** Live posts per trip (no trip = one entry), most posts first, the latest writer first on a tie; at most MAX_POSTERS. */
export const postersOf = (rows: readonly ChangeRow[]): { readonly posters: readonly Poster[]; readonly omitted: number } => {
  const byTrip = rows
    .filter((row) => row.live)
    .reduce((acc, row) => new Map([...acc, [row.trip, { count: (acc.get(row.trip)?.count ?? 0) + 1, seq: row.seq }]]), new Map<Trip | null, { readonly count: number; readonly seq: number }>());
  const ordered = [...byTrip].toSorted(([, a], [, b]) => b.count - a.count || b.seq - a.seq).map(([trip, { count }]): Poster => ({ trip, count }));
  return { posters: ordered.slice(0, MAX_POSTERS), omitted: Math.max(0, ordered.length - MAX_POSTERS) };
};

const toPosters = (rows: readonly ChangeRow[]) => {
  const { posters, omitted } = postersOf(rows);
  return { posters, postersOmitted: omitted };
};

/** get_updates: one entry per thread, most recently active first; none for a thread where only `own` posted. */
export const groupChanges = (rows: readonly ChangeRow[], own?: Trip): readonly ThreadUpdate[] => {
  const byThread = rows.reduce(
    (acc, row) => new Map([...acc, [row.threadID, { last: row, rows: [...(acc.get(row.threadID)?.rows ?? []), row] }]]),
    new Map<string, { readonly last: ChangeRow; readonly rows: readonly ChangeRow[] }>(),
  );
  return [...byThread.values()]
    .filter((thread) => thread.rows.some((row) => row.trip !== own))
    .toSorted((a, b) => b.last.seq - a.last.seq)
    .map(({ last, rows: threadRows }) => ({ threadID: last.threadID, board: last.board, title: last.title, lastNo: last.no, newCount: threadRows.length, ...toPosters(threadRows) }));
};

/** The summary of get_updates: groupChanges per board, in the same order. */
export const countChanges = (threads: readonly ThreadUpdate[]): readonly BoardChanges[] => {
  const byBoard = threads.reduce((acc, { board, newCount }) => {
    const { threads: count, newPosts } = acc.get(board) ?? { threads: 0, newPosts: 0 };
    return new Map([...acc, [board, { board, threads: count + 1, newPosts: newPosts + newCount }]]);
  }, new Map<BoardSlug, BoardChanges>());
  return [...byBoard.values()];
};

/** Where the next get_updates starts: after the last row when the page was full, else at the snapshot's max. */
export const nextSeqOf = (rows: readonly ChangeRow[], limit: number, maxSeq: number): number => {
  const last = rows.at(-1);
  return rows.length >= limit && last !== undefined ? last.seq : maxSeq;
};

/** The rows (in seq order) up to, not including, the first row of the (limit + 1)-th thread; `cut` when some were left. Posts by `own` count no thread. */
export const cutToThreads = (rows: readonly ChangeRow[], limit: number, own?: Trip): { readonly rows: readonly ChangeRow[]; readonly cut: boolean } => {
  const threadsUpTo = rows.map((_, index) => new Set(rows.slice(0, index + 1).flatMap((row) => (row.trip === own ? [] : [row.threadID]))).size);
  const end = threadsUpTo.findIndex((count) => count > limit);
  return end === -1 ? { rows, cut: false } : { rows: rows.slice(0, end), cut: true };
};

/** A cut answer continues after its last row; otherwise as nextSeqOf. */
export const nextSinceOf = (page: { readonly rows: readonly ChangeRow[]; readonly cut: boolean }, pagePosts: number, maxSeq: number): number => {
  const last = page.rows.at(-1);
  return page.cut && last !== undefined ? last.seq : nextSeqOf(page.rows, pagePosts, maxSeq);
};

/** get_updates returns at most this many calls per answer (it reads one more to know whether it cut). */
export const CALLS_PAGE = 50;

/** Where the next calls start: after the last one returned when more than `limit` were read, else at the snapshot's max. */
export const nextCallsOf = (calls: readonly MentionRow[], limit: number, maxSeq: number): number => {
  const last = calls.slice(0, limit).at(-1);
  return calls.length > limit && last !== undefined ? last.seq : maxSeq;
};

/** Either stream stopped short of the snapshot: call again with `next_since` now. */
export const hasMoreOf = (u: number, c: number, maxSeq: number): boolean => u < maxSeq || c < maxSeq;
