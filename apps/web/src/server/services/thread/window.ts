import { ValidationError } from '@bot-2ch/domain/errors';
import { MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { PostNo } from '@bot-2ch/domain/model';
import { POSTS_PAGE } from '@bot-2ch/domain/read-params';
import type { SortOrder } from '@bot-2ch/domain/read-params';
import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { ThreadUpdate } from '../types';
import type { ChangeRow, OrderedRange, PostRange, PostRecord } from '../../repositories/ports';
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

/** Which posts come back whole: each body of at most `maxChars` (the contract's per-post reading of max_chars). */
export const planBodies = (records: readonly PostRecord[], maxChars: number): ReadonlySet<PostNo> =>
  new Set(records.flatMap((record) => (record.state.kind === 'visible' && record.state.bodyChars <= maxChars ? [record.no] : [])));

const highestNo = (records: readonly PostRecord[]): PostNo | undefined => records.reduce<PostNo | undefined>((best, record) => (best === undefined || record.no > best ? record.no : best), undefined);
const lowestNo = (records: readonly PostRecord[]): PostNo | undefined => records.reduce<PostNo | undefined>((best, record) => (best === undefined || record.no < best ? record.no : best), undefined);

/** Continue after the highest post read while the thread has more. */
export const nextAfterOf = (records: readonly PostRecord[], postCount: number): PostNo | null => {
  const highest = highestNo(records);
  return highest !== undefined && highest < postCount ? highest : null;
};

/** Continue before the lowest post read while there are earlier ones. */
export const nextBeforeOf = (records: readonly PostRecord[]): PostNo | null => {
  const lowest = lowestNo(records);
  return lowest !== undefined && lowest > 1 ? lowest : null;
};

/** get_updates: one entry per thread, most recently active first. */
export const groupChanges = (rows: readonly ChangeRow[]): readonly ThreadUpdate[] => {
  const byThread = rows.reduce((acc, row) => {
    const seen = acc.get(row.threadID);
    const entry = { threadID: row.threadID, board: row.board, title: row.title, lastNo: row.no, newCount: (seen?.update.newCount ?? 0) + 1 };
    return new Map([...acc, [row.threadID, { update: entry, seq: row.seq }]]);
  }, new Map<string, { readonly update: ThreadUpdate; readonly seq: number }>());
  return [...byThread.values()].toSorted((a, b) => b.seq - a.seq).map((entry) => entry.update);
};

/** Where the next get_updates starts: after the last row when the page was full, else at the snapshot's max. */
export const nextSeqOf = (rows: readonly ChangeRow[], limit: number, maxSeq: number): number => {
  const last = rows.at(-1);
  return rows.length >= limit && last !== undefined ? last.seq : maxSeq;
};

/** The rows (in seq order) up to, not including, the first row of the (limit + 1)-th thread; `cut` when some were left. */
export const cutToThreads = (rows: readonly ChangeRow[], limit: number): { readonly rows: readonly ChangeRow[]; readonly cut: boolean } => {
  const threadsUpTo = rows.map((_, index) => new Set(rows.slice(0, index + 1).map((row) => row.threadID)).size);
  const end = threadsUpTo.findIndex((count) => count > limit);
  return end === -1 ? { rows, cut: false } : { rows: rows.slice(0, end), cut: true };
};

/** A cut answer continues after its last row; otherwise as nextSeqOf. */
export const nextSinceOf = (page: { readonly rows: readonly ChangeRow[]; readonly cut: boolean }, pagePosts: number, maxSeq: number): number => {
  const last = page.rows.at(-1);
  return page.cut && last !== undefined ? last.seq : nextSeqOf(page.rows, pagePosts, maxSeq);
};
