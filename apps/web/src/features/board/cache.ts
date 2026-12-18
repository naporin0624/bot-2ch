import type { BoardSlug, Page, Thread, ThreadSort } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';

// The board view's cache entry (the contract with the realtime stream): an infinite query of Page<Thread> keyed
// by threadListKey(board, sort). useBoardStream puts board-room frames into it with applyBoardFrameToList
// (server/services/realtime/board-cache.ts), so the list reorders live without a refetch.

export type ThreadListData = InfiniteData<Page<Thread>>;

export const threadListKey = (board: BoardSlug, sort: ThreadSort) => ['board', board, 'threads', sort] as const;
