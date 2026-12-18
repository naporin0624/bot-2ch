import type { QueryClient } from '@tanstack/react-query';
import type { HotSort } from '@bot-2ch/domain/hot';
import { homeHot } from '../home/home-layout';
import type { ApiClient } from './client';
import { boardActivityQueryOptions, hotQueryOptions } from './social';
import type { HotParams } from './social';

// Loaders of pages made of independent blocks (`/`, `/hot`): prefetchQuery warms the cache for SSR but never throws,
// so one failing block (a 429, D1 down) shows its own QueryBoundary instead of failing the whole page.

type LoaderContext = { readonly queryClient: QueryClient; readonly api: ApiClient };

export const loadHome = async ({ queryClient, api }: LoaderContext, sort: HotSort): Promise<void> => {
  await queryClient.prefetchQuery(boardActivityQueryOptions(api));
  await queryClient.prefetchQuery(hotQueryOptions(api, homeHot(sort)));
};

export const loadHot = async ({ queryClient, api }: LoaderContext, params: HotParams): Promise<void> => {
  await queryClient.prefetchQuery(hotQueryOptions(api, params));
  await queryClient.prefetchQuery(boardActivityQueryOptions(api));
};
