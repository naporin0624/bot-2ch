import type { Board, BoardSlug, Page, PageCursor, Post, PostNo, Thread, ThreadID, ThreadSort } from '@bot-2ch/domain/model';
import { hc } from 'hono/client';
import { z } from 'zod';
import type { AppType } from '../../server/app';
import { CSRF_HEADER } from '../../server/csrf-header';
import type { PostChunk, SearchHit, ThreadPosts } from '../../server/services/types';

// Typed REST client for the read-only UI (design spec §3.1 /api/*). The fetch is injected: the browser's
// fetch, or during SSR the in-process one that server.ts passes through the Start request context.

export type ApiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** A non-2xx answer; `code` is the body's `error` (a DomainErrorCode, NOT_FOUND, …) or `UNKNOWN`. */
export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`API request failed: ${status} ${code}`);
  }
}

export const createApiClient = (fetch: ApiFetch) => hc<AppType>('/', { fetch });

export type ApiClient = ReturnType<typeof createApiClient>;

/**
 * The posts a read of the thread view asks for: head (the first page from >>1) and after (a forward gap read bounded
 * by `until`, or the realtime pull) ascending; tail and before (backward gap reads, Latest) newest first.
 */
export type PostsWindow =
  | { readonly kind: 'head' }
  | { readonly kind: 'tail' }
  | { readonly kind: 'before'; readonly before: PostNo }
  | { readonly kind: 'after'; readonly after: PostNo; readonly until?: PostNo };

/** Posts per page of the thread view. */
export const POSTS_PAGE_SIZE = 50;

type Answer = { readonly status: number; json(): Promise<unknown> };

const ErrorBodySchema = z.object({ error: z.string() });

const bodyOf = async (response: Answer): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
};

const errorCode = async (response: Answer): Promise<string> => {
  const parsed = ErrorBodySchema.safeParse(await bodyOf(response));
  return parsed.success ? parsed.data.error : 'UNKNOWN';
};

/** The query boundary: TanStack Query wants a throw, so a failed answer becomes an ApiError. */
export const failure = async (response: Answer): Promise<ApiError> => new ApiError(response.status, await errorCode(response));

const windowQuery = (window: PostsWindow, maxChars: number) => {
  const common = { limit: String(POSTS_PAGE_SIZE), max_chars: String(maxChars) };
  switch (window.kind) {
    case 'head':
      return common;
    case 'tail':
      return { ...common, tail: '1' as const, order: 'desc' as const };
    case 'before':
      return { ...common, before: String(window.before), order: 'desc' as const };
    case 'after':
      return window.until === undefined ? { ...common, after: String(window.after) } : { ...common, after: String(window.after), until: String(window.until) };
    default: {
      const _exhaustive: never = window;
      return _exhaustive;
    }
  }
};

export const listBoards = async (client: ApiClient, cursor?: PageCursor): Promise<Page<Board>> => {
  const response = await client.api.boards.$get({ query: { cursor } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const getBoard = async (client: ApiClient, slug: BoardSlug): Promise<Board> => {
  const response = await client.api.boards[':slug'].$get({ param: { slug } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

/** What the page may show this viewer: only whether the admin controls appear (the server still checks). */
export type Viewer = { readonly admin: boolean };

export const getViewer = async (client: ApiClient): Promise<Viewer> => {
  const response = await client.api.viewer.$get();
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

/** The browser adds the Origin; the header and the JSON body make it a request a cross-site form cannot send. */
export const deleteBoard = async (client: ApiClient, slug: BoardSlug, reason: string): Promise<void> => {
  const response = await client.api.boards[':slug'].$delete({ param: { slug }, json: { reason } }, { headers: { [CSRF_HEADER]: '1' } });
  switch (response.status) {
    case 200:
      return;
    default:
      throw await failure(response);
  }
};

export const listThreads = async (client: ApiClient, board: BoardSlug, sort: ThreadSort, cursor?: PageCursor): Promise<Page<Thread>> => {
  const response = await client.api.boards[':slug'].threads.$get({ param: { slug: board }, query: { sort, cursor } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const getThread = async (client: ApiClient, threadID: ThreadID): Promise<Thread> => {
  const response = await client.api.threads[':id'].$get({ param: { id: threadID } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const readPosts = async (client: ApiClient, threadID: ThreadID, window: PostsWindow, maxChars: number): Promise<ThreadPosts> => {
  const response = await client.api.threads[':id'].posts.$get({ param: { id: threadID }, query: windowQuery(window, maxChars) });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const getPost = async (client: ApiClient, threadID: ThreadID, no: PostNo): Promise<Post> => {
  const response = await client.api.threads[':id'].posts[':no'].$get({ param: { id: threadID, no: String(no) } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const readChunk = async (client: ApiClient, threadID: ThreadID, no: PostNo, offset: number, length: number): Promise<PostChunk> => {
  const response = await client.api.threads[':id'].posts[':no'].chunk.$get({ param: { id: threadID, no: String(no) }, query: { offset: String(offset), length: String(length) } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const search = async (client: ApiClient, query: string, board?: BoardSlug): Promise<readonly SearchHit[]> => {
  const response = await client.api.search.$get({ query: { q: query, board } });
  switch (response.status) {
    case 200:
      return (await response.json()).hits;
    default:
      throw await failure(response);
  }
};
