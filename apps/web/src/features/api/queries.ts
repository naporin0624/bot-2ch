import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import type { BoardSlug, PageCursor, PostNo, ThreadID, ThreadSort } from '@bot-2ch/domain/model';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { threadListKey } from '../board/cache';
import { type ThreadPostsData, threadPostsKey } from '../thread/cache';
import { type ApiClient, type PostsWindow, getBoard, getPost, listBoards, listThreads, readPosts, search } from './client';

// One queryOptions factory per resource: the route loader and the component share them (declarative-data-loading).

export const boardsQueryOptions = (client: ApiClient) => queryOptions({ queryKey: ['boards'] as const, queryFn: async () => listBoards(client) });

export const boardQueryOptions = (client: ApiClient, slug: BoardSlug) => queryOptions({ queryKey: ['board', slug] as const, queryFn: async () => getBoard(client, slug) });

export const threadListQueryOptions = (client: ApiClient, board: BoardSlug, sort: ThreadSort) =>
  infiniteQueryOptions({
    queryKey: threadListKey(board, sort),
    queryFn: async ({ pageParam }) => listThreads(client, board, sort, pageParam),
    initialPageParam: undefined as PageCursor | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

const HEAD: PostsWindow = { kind: 'head' };

/**
 * The thread from >>1: the head page, then the pages the view's range reads (gaps, 最新へ) and the stream's pulls add
 * to the same entry. Bodies over MAX_RENDER_CHARS come back truncated ("続きを読む").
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
