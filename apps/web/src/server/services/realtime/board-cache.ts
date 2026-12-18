import type { Page, Thread, ThreadSort } from '@bot-2ch/domain/model';
import type { BoardFrame } from './wire';

// useBoardStream's cache update: a board room frame replaces rows in the cached first page and re-sorts it
// (design spec §2.3: the board signal carries the metadata, so no pull is needed).

const sortKey = (sort: ThreadSort, item: Thread): number => {
  switch (sort) {
    case 'bump':
      return item.lastPostedAt;
    case 'new':
      return item.createdAt;
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

/** Newest first; ties by id, newest first (ULIDs sort by time). */
export const compareThreads =
  (sort: ThreadSort) =>
  (a: Thread, b: Thread): number =>
    sortKey(sort, b) - sortKey(sort, a) || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);

/** A pulled row never goes back to an older version (a late notify can be flushed after a newer one). */
const newer = (current: Thread, next: Thread): Thread => (next.postCount >= current.postCount ? next : current);

/** On a cut page, an unknown thread belongs here only if it sorts before the last row. */
const belongs = (items: readonly Thread[], hasNext: boolean, sort: ThreadSort, item: Thread): boolean => {
  const last = items.at(-1);
  return !hasNext || last === undefined || compareThreads(sort)(item, last) < 0;
};

const upsert = (items: readonly Thread[], hasNext: boolean, sort: ThreadSort, item: Thread): readonly Thread[] => {
  const current = items.find((existing) => existing.id === item.id);
  if (current !== undefined) return items.map((existing) => (existing === current ? newer(current, item) : existing));
  return belongs(items, hasNext, sort, item) ? [...items, item] : items;
};

export const applyBoardFrame = (cached: Page<Thread> | undefined, frame: BoardFrame, sort: ThreadSort): Page<Thread> | undefined => {
  if (cached === undefined) return undefined;
  const hasNext = cached.nextCursor !== null;
  const kept = cached.items.filter((item) => !frame.deleted.includes(item.id));
  const items = frame.upserted.reduce<readonly Thread[]>((acc, item) => upsert(acc, hasNext, sort, item), kept).toSorted(compareThreads(sort));
  return { items, nextCursor: cached.nextCursor };
};
