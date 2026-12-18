import type { BoardSlug, Page, PageCursor, Thread, ThreadID, ThreadSort } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';
import type { RealtimeSignal } from '../../server/services/types';

// The board view's cache entry (the contract with the realtime stream): an infinite query of Page<Thread> keyed
// by threadListKey(board, sort). The realtime hook applies each board-room signal with applyBoardSignal to the
// entries of both sorts, so the list reorders live without a refetch.

export type ThreadListData = InfiniteData<Page<Thread>, PageCursor | undefined>;

export const threadListKey = (board: BoardSlug, sort: ThreadSort) => ['board', board, 'threads', sort] as const;

/** Bump order: last post first; ties by id, newer ULID first. */
export const compareBump = (a: Thread, b: Thread): number => b.lastPostedAt - a.lastPostedAt || b.id.localeCompare(a.id);

/** Creation order: newest first; ties by id, newer ULID first. */
export const compareNew = (a: Thread, b: Thread): number => b.createdAt - a.createdAt || b.id.localeCompare(a.id);

const withoutThread = (data: ThreadListData, id: ThreadID): ThreadListData => ({
  ...data,
  pages: data.pages.map((page) => ({ ...page, items: page.items.filter((item) => item.id !== id) })),
});

/** Moves the thread into the first page at its sorted place (it is at least as new as anything loaded). */
const placeFirst = (data: ThreadListData, thread: Thread, compare: (a: Thread, b: Thread) => number): ThreadListData => {
  const rest = withoutThread(data, thread.id);
  const [first, ...others] = rest.pages;
  if (first === undefined) return data;
  return { ...rest, pages: [{ ...first, items: [...first.items, thread].toSorted(compare) }, ...others] };
};

/** Updates the row in place, wherever it is. */
const replaceThread = (data: ThreadListData, thread: Thread): ThreadListData => ({
  ...data,
  pages: data.pages.map((page) => ({ ...page, items: page.items.map((item) => (item.id === thread.id ? thread : item)) })),
});

const onThreadSignal = (data: ThreadListData, sort: ThreadSort, kind: 'threadCreated' | 'threadBumped', thread: Thread): ThreadListData => {
  switch (sort) {
    case 'bump':
      return placeFirst(data, thread, compareBump);
    case 'new':
      return kind === 'threadCreated' ? placeFirst(data, thread, compareNew) : replaceThread(data, thread);
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

/** Applies one board-room signal to the list of `board` in `sort` order; signals of other boards change nothing. */
export const applyBoardSignal = (data: ThreadListData, board: BoardSlug, sort: ThreadSort, signal: RealtimeSignal): ThreadListData => {
  switch (signal.kind) {
    case 'threadCreated':
    case 'threadBumped':
      return signal.thread.board === board ? onThreadSignal(data, sort, signal.kind, signal.thread) : data;
    case 'threadDeleted':
      return signal.board === board ? withoutThread(data, signal.threadID) : data;
    case 'posted':
    case 'postDeleted':
      return data;
    default: {
      const _exhaustive: never = signal;
      return _exhaustive;
    }
  }
};
