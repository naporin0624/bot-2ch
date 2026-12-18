import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';

// Seam to the realtime stream (apps/web/src/realtime/). The UI only calls these two hooks and never reads their
// return value. The contract is the cache: the hooks write into
//   - threadPostsKey(threadID)  (features/thread/cache.ts): appendPosts after an `after=lastSeenNo` pull
//     (initial lastSeenNo = lastLoadedNo), replacePost after a postDeleted signal;
//   - threadListKey(board, sort) for both sorts (features/board/cache.ts): applyBoardSignal per board signal.
// Until the stream is merged they do nothing; the integrator points these exports at the real hooks.

export type UseThreadStream = (threadID: ThreadID) => unknown;
export type UseBoardStream = (board: BoardSlug) => unknown;

export const useThreadStream: UseThreadStream = () => undefined;
export const useBoardStream: UseBoardStream = () => undefined;
