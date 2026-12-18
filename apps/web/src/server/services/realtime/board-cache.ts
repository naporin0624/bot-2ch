import type { Page, Thread, ThreadSort } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';
import { compareThreadVersion } from './board-batch';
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

/** A row never goes back to an older version (a late notify can be flushed after a newer one); a tie keeps the row. */
const newer = (current: Thread, next: Thread): Thread => (compareThreadVersion(next, current) > 0 ? next : current);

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

const applyToPage = (cached: Page<Thread>, frame: BoardFrame, sort: ThreadSort): Page<Thread> => {
  const hasNext = cached.nextCursor !== null;
  const kept = cached.items.filter((item) => !frame.deleted.includes(item.id));
  const items = frame.upserted.reduce<readonly Thread[]>((acc, item) => upsert(acc, hasNext, sort, item), kept).toSorted(compareThreads(sort));
  return { items, nextCursor: cached.nextCursor };
};

export const applyBoardFrame = (cached: Page<Thread> | undefined, frame: BoardFrame, sort: ThreadSort): Page<Thread> | undefined =>
  cached === undefined ? undefined : applyToPage(cached, frame, sort);

/**
 * The board view's infinite list: the frame lands in the first page (an upsert is at least as new as anything
 * loaded); later pages lose the deleted rows and any row the first page now holds.
 */
export const applyBoardFrameToList = (cached: InfiniteData<Page<Thread>> | undefined, frame: BoardFrame, sort: ThreadSort): InfiniteData<Page<Thread>> | undefined => {
  if (cached === undefined) return undefined;
  const [first, ...rest] = cached.pages;
  if (first === undefined) return cached;
  const head = applyToPage(first, frame, sort);
  const taken = new Set<string>([...frame.deleted, ...head.items.map((item) => item.id)]);
  const later = rest.map((page) => ({ ...page, items: page.items.filter((item) => !taken.has(item.id)) }));
  return { ...cached, pages: [head, ...later] };
};
