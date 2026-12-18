import { MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { PostNo } from '@bot-2ch/domain/model';
import type { ThreadUpdate } from '../types';
import type { ChangeRow, PostRange, PostRecord } from '../../repositories/ports';
import type { PostWindow } from '../types';

export const DEFAULT_WINDOW_POSTS = 50;
export const MAX_WINDOW_POSTS = 100;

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

/**
 * Which posts come back whole: in order, a body that fits what is left of `maxChars` is whole and spends its
 * length; a longer one comes back as its excerpt and spends that.
 */
export const planBodies = (records: readonly PostRecord[], maxChars: number): ReadonlySet<PostNo> =>
  records.reduce(
    (acc, record) => {
      if (record.state.kind === 'deleted') return acc;
      const { bodyChars, excerpt } = record.state;
      if (bodyChars <= acc.left) return { left: acc.left - bodyChars, whole: new Set([...acc.whole, record.no]) };
      return { left: Math.max(0, acc.left - Array.from(excerpt).length), whole: acc.whole };
    },
    { left: maxChars, whole: new Set<PostNo>() },
  ).whole;

/** Continue after the last post read while the thread has more. */
export const nextAfterOf = (records: readonly PostRecord[], postCount: number): PostNo | null => {
  const last = records.at(-1);
  return last !== undefined && last.no < postCount ? last.no : null;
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
