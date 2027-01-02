import type { FetchQueryOptions, QueryClient, QueryKey } from '@tanstack/react-query';
import type { HotSort } from '@bot-2ch/domain/hot';
import { homeHot } from '../home/home-layout';
import type { ApiClient } from './client';
import { sharesQueryOptions, topicsQueryOptions } from './queries';
import { tryOnce } from './query-client';
import { boardActivityQueryOptions, hotQueryOptions } from './social';
import type { HotParams } from './social';

// Loaders of pages made of independent blocks (`/`, `/hot`, `/shared`): prefetchQuery warms the cache for SSR but never throws,
// so one failing block (a 429, D1 down) shows its own QueryBoundary instead of failing the whole page.
// The blocks start together: on return the router draws the page while its loader runs, and a block whose read has not
// started would still show the failure of the last visit.

type LoaderContext = { readonly queryClient: QueryClient; readonly api: ApiClient; readonly preload: boolean };

/**
 * The router keeps this loader's preload as a success, so arrival does not run it again, and a suspense query throws a
 * failure it finds in the cache without reading. Forgetting a preload's failure makes the block read on arrival.
 */
const warmBlock = async <TData, TKey extends QueryKey>({ queryClient, preload }: LoaderContext, options: FetchQueryOptions<TData, Error, TData, TKey>): Promise<void> => {
  await queryClient.prefetchQuery(tryOnce(options));
  const { queryKey } = options;
  if (preload && queryClient.getQueryData(queryKey) === undefined) queryClient.removeQueries({ queryKey });
};

export const loadHome = async (context: LoaderContext, sort: HotSort): Promise<void> => {
  const topics = warmBlock(context, topicsQueryOptions(context.api));
  const activity = warmBlock(context, boardActivityQueryOptions(context.api));
  const hot = warmBlock(context, hotQueryOptions(context.api, homeHot(sort)));
  await topics;
  await activity;
  await hot;
};

/** /hot without a ranking: only the boards to choose from. */
export const loadBoardChoices = async (context: LoaderContext): Promise<void> => {
  await warmBlock(context, boardActivityQueryOptions(context.api));
};

export const loadHot = async (context: LoaderContext, params: HotParams): Promise<void> => {
  const hot = warmBlock(context, hotQueryOptions(context.api, params));
  const activity = warmBlock(context, boardActivityQueryOptions(context.api));
  await hot;
  await activity;
};

export const loadShared = async (context: LoaderContext): Promise<void> => {
  await warmBlock(context, sharesQueryOptions(context.api));
};
