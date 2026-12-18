import { DEFAULT_HOT_WINDOW, hotWindowSchema } from '@bot-2ch/domain/hot';
import type { HotWindow } from '@bot-2ch/domain/hot';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { MAX_QUERY_CHARS, boardSlugSchema } from '@bot-2ch/domain/schemas';
import { z } from 'zod';
import type { HotParams } from '../api/social';
import { HOT_WINDOW_LABELS } from './format-rate';

// /hot keeps every filter in the URL (shareable): the title keyword `q`, the `window` and the `board`.

/** The filters as the page uses them; the window always has a value. */
export type HotSearch = { readonly q?: string; readonly window: HotWindow; readonly board?: BoardSlug };

/** Threads /hot lists. */
export const HOT_PAGE_LIMIT = 50;

const querySchema = z.string().trim().min(1).max(MAX_QUERY_CHARS);

/** A missing or invalid value is dropped: no keyword, the default window, every board. */
export const validateHotSearch = (raw: Record<string, unknown>): Partial<HotSearch> => ({
  q: querySchema.safeParse(raw['q']).data,
  window: hotWindowSchema.safeParse(raw['window']).data,
  board: boardSlugSchema.safeParse(raw['board']).data,
});

export const resolveHotSearch = (search: Partial<HotSearch>): HotSearch => ({ ...search, window: search.window ?? DEFAULT_HOT_WINDOW });

export const toHotParams = (search: HotSearch): HotParams => ({
  window: search.window,
  limit: HOT_PAGE_LIMIT,
  ...(search.q === undefined ? {} : { query: search.q }),
  ...(search.board === undefined ? {} : { board: search.board }),
});

/** Only a ranking of one board has a room to follow, and not with a keyword: each refetch would spend a search. */
export const followedBoard = (search: HotSearch): BoardSlug | undefined => (search.q === undefined ? search.board : undefined);

export const hotWindowLabel = (window: HotWindow): string => HOT_WINDOW_LABELS.find((entry) => entry.window === window)?.label ?? '';

export type BoardOption = { readonly slug: BoardSlug; readonly title: string };

/** The select's boards: the listed ones, plus the selected board by its slug when it is past them (the list is capped). */
export const boardOptions = (listed: readonly BoardOption[], selected: BoardSlug | undefined): readonly BoardOption[] =>
  selected === undefined || listed.some((option) => option.slug === selected) ? listed : [...listed, { slug: selected, title: selected }];
