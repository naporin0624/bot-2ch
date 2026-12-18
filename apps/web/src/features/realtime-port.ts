import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import type { BoardSlug, PostNo, ThreadID, ThreadSort } from '@bot-2ch/domain/model';
import { useCallback, useMemo, useState } from 'react';
import { useBoardRefresh as useBoardRoomRefresh } from '../realtime/use-board-refresh';
import { useBoardStream as useBoardRoom } from '../realtime/use-board-stream';
import { useThreadStream as useThreadRoom } from '../realtime/use-thread-stream';
import { useApiClient } from './api/api-context';
import { getPost, readPosts } from './api/client';
import { postQueryKey } from './api/queries';
import { hotQueryOptions } from './api/social';
import type { HotParams } from './api/social';
import { threadListKey } from './board/cache';
import { threadPostsKey } from './thread/cache';

// The views' seam to the realtime stream (apps/web/src/realtime/): the hooks write into the views' caches,
// threadPostsKey (appendPosts after an `after=lastSeenNo` pull, replacePost after a deletion), the post's preview
// query (postQueryKey) and threadListKey (board-room frames).

/** The last loaded no when this thread was first shown: later appends must not redial the socket. */
const useInitialLastNo = (threadID: ThreadID, lastNo: number): number => {
  const [initial, setInitial] = useState({ threadID, lastNo });
  if (initial.threadID === threadID) return initial.lastNo;
  setInitial({ threadID, lastNo });
  return lastNo;
};

export const useThreadStream = (threadID: ThreadID, lastLoadedNo: number): void => {
  const client = useApiClient();
  const initialLastNo = useInitialLastNo(threadID, lastLoadedNo);
  const queryKey = useMemo(() => threadPostsKey(threadID), [threadID]);
  const fetchPage = useCallback(async (id: ThreadID, afterNo: number) => readPosts(client, id, { kind: 'after', after: afterNo as PostNo }, MAX_RENDER_CHARS), [client]);
  const fetchPost = useCallback(async (id: ThreadID, no: PostNo) => getPost(client, id, no), [client]);
  useThreadRoom({ threadID, initialLastNo, queryKey, fetchPage, fetchPost, postKey: postQueryKey });
};

export const useBoardStream = (board: BoardSlug, sort: ThreadSort): void => {
  const queryKey = useMemo(() => threadListKey(board, sort), [board, sort]);
  useBoardRoom({ board, sort, queryKey });
};

/** A 勢い ranking of one board: the board room's frames mark it stale. */
export const useBoardRefresh = (board: BoardSlug, params: HotParams): void => {
  const client = useApiClient();
  const { window, query, limit } = params;
  // Keyed on the values, so a params object rebuilt on each render keeps the same room.
  const queryKey = useMemo(
    () => hotQueryOptions(client, { window, board, ...(query === undefined ? {} : { query }), ...(limit === undefined ? {} : { limit }) }).queryKey,
    [client, window, board, query, limit],
  );
  useBoardRoomRefresh({ board, queryKey });
};
