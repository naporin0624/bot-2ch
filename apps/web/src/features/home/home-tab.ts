import { z } from 'zod';

// The top page's tab on narrow screens, kept in the URL (`?tab=boards`); hot is the default and stays out of it.

export const homeTabSchema = z.enum(['hot', 'boards']);
export type HomeTab = z.output<typeof homeTabSchema>;

export type HomeSearch = { readonly tab?: HomeTab };

export const validateHomeSearch = (raw: Record<string, unknown>): HomeSearch => ({ tab: homeTabSchema.safeParse(raw['tab']).data });

export const homeTabOf = (search: HomeSearch): HomeTab => search.tab ?? 'hot';

export const tabSearch = (tab: HomeTab): HomeSearch => ({ tab: tab === 'hot' ? undefined : tab });
