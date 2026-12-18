import type { HotSort, HotWindow } from '@bot-2ch/domain/hot';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { type ApiClient, failure } from './client';

// The top page, /hot and /trips/$trip: one queryOptions factory per resource (declarative-data-loading).

export type HotParams = { readonly window: HotWindow; readonly sort: HotSort; readonly query?: string; readonly board?: BoardSlug; readonly limit?: number };

/** Lists across boards have no single board room to follow, so they refresh on a timer. */
export const HOT_REFRESH_MS = 60_000;

const getHot = async (client: ApiClient, params: HotParams) => {
  const response = await client.api.hot.$get({
    query: { window: params.window, sort: params.sort, query: params.query, board: params.board, limit: params.limit === undefined ? undefined : String(params.limit) },
  });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

/** A title query spends the viewer's search budget on every fetch, so it is fetched only when asked for (no timer, focus or remount). */
const QUERIED_REFRESH = { refetchInterval: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false, refetchOnMount: false } as const;

export const hotQueryOptions = (client: ApiClient, params: HotParams) =>
  queryOptions({
    queryKey: ['hot', params.window, params.sort, params.query ?? null, params.board ?? null, params.limit ?? null] as const,
    queryFn: async () => getHot(client, params),
    ...(params.query === undefined ? { refetchInterval: HOT_REFRESH_MS } : QUERIED_REFRESH),
  });

const getBoardActivity = async (client: ApiClient) => {
  const response = await client.api.activity.boards.$get();
  switch (response.status) {
    case 200:
      return (await response.json()).boards;
    default:
      throw await failure(response);
  }
};

export const boardActivityQueryOptions = (client: ApiClient) =>
  queryOptions({ queryKey: ['activity', 'boards'] as const, queryFn: async () => getBoardActivity(client), refetchInterval: HOT_REFRESH_MS });

const getTripPosts = async (client: ApiClient, trip: string, cursor: string | undefined) => {
  const response = await client.api.latest.$get({ query: { trip, cursor } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const tripPostsQueryOptions = (client: ApiClient, trip: string) =>
  infiniteQueryOptions({
    queryKey: ['trip', trip, 'posts'] as const,
    queryFn: async ({ pageParam }) => getTripPosts(client, trip, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

const getTripMentions = async (client: ApiClient, trip: string, cursor: string | undefined) => {
  const response = await client.api.mentions.$get({ query: { trip, cursor } });
  switch (response.status) {
    case 200:
      return response.json();
    default:
      throw await failure(response);
  }
};

export const tripMentionsQueryOptions = (client: ApiClient, trip: string) =>
  infiniteQueryOptions({
    queryKey: ['trip', trip, 'mentions'] as const,
    queryFn: async ({ pageParam }) => getTripMentions(client, trip, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
