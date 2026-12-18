import { DEFAULT_HOT_SORT, hotSortSchema } from '@bot-2ch/domain/hot';
import type { HotSort } from '@bot-2ch/domain/hot';
import { z } from 'zod';

// The top page's tab on narrow screens (`?tab=boards`) and the hot block's order (`?sort=latest`), kept in the URL;
// the defaults (hot, momentum) stay out of it.

export const homeTabSchema = z.enum(['hot', 'boards']);
export type HomeTab = z.output<typeof homeTabSchema>;

export type HomeSearch = { readonly tab?: HomeTab; readonly sort?: HotSort };

export const validateHomeSearch = (raw: Record<string, unknown>): HomeSearch => ({ tab: homeTabSchema.safeParse(raw['tab']).data, sort: hotSortSchema.safeParse(raw['sort']).data });

export const homeTabOf = (search: HomeSearch): HomeTab => search.tab ?? 'hot';

export const tabSearch = (tab: HomeTab): HomeSearch => ({ tab: tab === 'hot' ? undefined : tab });

export const homeHotSortOf = (search: HomeSearch): HotSort => search.sort ?? DEFAULT_HOT_SORT;
