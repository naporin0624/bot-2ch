import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import type { BoardSlug, PageCursor, PostNo, ThreadID, ThreadSort } from '@bot-2ch/domain/model';
import { infiniteQueryOptions, isServer, queryOptions } from '@tanstack/react-query';
import { threadListKey } from '../board/cache';
import { type ThreadPostsData, threadPostsKey } from '../thread/cache';
import { type ApiClient, ApiError, type PostsWindow, getBoard, getPost, getViewer, listThreads, readPosts, search } from './client';

const MAX_RETRIES = 3;

/** TanStack Query's defaults (three retries in the browser, none during SSR), except that a 404 is never retried. */
export const retryUnlessNotFound =
  (onServer: boolean) =>
  (failureCount: number, error: Error): boolean =>
    !onServer && !(error instanceof ApiError && error.status === 404) && failureCount < MAX_RETRIES;

// One queryOptions factory per resource: the route loader and the component share them (declarative-data-loading).

/** Whether the admin controls show; the server checks the principal again on every write. */
export const viewerQueryOptions = (client: ApiClient) => queryOptions({ queryKey: ['viewer'] as const, queryFn: async () => getViewer(client) });

export const boardQueryKey = (slug: BoardSlug) => ['board', slug] as const;

/** A 404 is final (the board was deleted): no retry, so the deleted notice shows at once. */
export const boardQueryOptions = (client: ApiClient, slug: BoardSlug) =>
  queryOptions({ queryKey: boardQueryKey(slug), queryFn: async () => getBoard(client, slug), retry: retryUnlessNotFound(isServer) });

export const threadListQueryOptions = (client: ApiClient, board: BoardSlug, sort: ThreadSort) =>
  infiniteQueryOptions({
    queryKey: threadListKey(board, sort),
    queryFn: async ({ pageParam }) => listThreads(client, board, sort, pageParam),
    initialPageParam: undefined as PageCursor | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

const HEAD: PostsWindow = { kind: 'head' };

/**
 * The thread from >>1: the head page, then the pages the view's range reads (gaps, Latest) and the stream's pulls add
 * to the same entry. Bodies over MAX_RENDER_CHARS come back truncated ("Read more").
 */
export const threadPostsQueryOptions = (client: ApiClient, threadID: ThreadID) =>
  queryOptions({
    queryKey: threadPostsKey(threadID),
    queryFn: async (): Promise<ThreadPostsData> => ({ pages: [await readPosts(client, threadID, HEAD, MAX_RENDER_CHARS)], pageParams: [HEAD] }),
    // Range reads and pulls are written into the entry; a refetch would drop them.
    staleTime: Number.POSITIVE_INFINITY,
  });

/** The key of one post's query; the realtime stream writes a re-read (deleted) post there too. */
export const postQueryKey = (threadID: ThreadID, no: PostNo) => ['thread', threadID, 'post', no] as const;

/** One post, for the `>>N` popover. */
export const postQueryOptions = (client: ApiClient, threadID: ThreadID, no: PostNo) => queryOptions({ queryKey: postQueryKey(threadID, no), queryFn: async () => getPost(client, threadID, no) });

export const searchQueryOptions = (client: ApiClient, query: string, board?: BoardSlug) =>
  queryOptions({ queryKey: ['search', query, board ?? null] as const, queryFn: async () => search(client, query, board) });
