import { DEFAULT_HOT_SORT, DEFAULT_HOT_WINDOW, hotSortSchema, hotWindowSchema } from '@bot-2ch/domain/hot';
import type { HotSort, HotWindow } from '@bot-2ch/domain/hot';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { MAX_QUERY_CHARS, boardSlugSchema } from '@bot-2ch/domain/schemas';
import { z } from 'zod';
import type { HotParams } from '../api/social';
import { HOT_WINDOW_LABELS } from './format-rate';

// /hot keeps every filter in the URL (shareable): the title keyword `q`, the `window`, the `board` and the `sort`.

/** The filters as the page uses them; the window and the sort always have a value. */
export type HotSearch = { readonly q?: string; readonly window: HotWindow; readonly board?: BoardSlug; readonly sort: HotSort };

/** Threads /hot lists. */
export const HOT_PAGE_LIMIT = 50;

const querySchema = z.string().trim().min(1).max(MAX_QUERY_CHARS);

/** A missing or invalid value is dropped: no keyword, the default window, every board. */
export const validateHotSearch = (raw: Record<string, unknown>): Partial<HotSearch> => ({
  q: querySchema.safeParse(raw['q']).data,
  window: hotWindowSchema.safeParse(raw['window']).data,
  board: boardSlugSchema.safeParse(raw['board']).data,
  sort: hotSortSchema.safeParse(raw['sort']).data,
});

export const resolveHotSearch = (search: Partial<HotSearch>): HotSearch => ({ ...search, window: search.window ?? DEFAULT_HOT_WINDOW, sort: search.sort ?? DEFAULT_HOT_SORT });

export const toHotParams = (search: HotSearch): HotParams => ({
  window: search.window,
  sort: search.sort,
  limit: HOT_PAGE_LIMIT,
  ...(search.q === undefined ? {} : { query: search.q }),
  ...(search.board === undefined ? {} : { board: search.board }),
});

/** Only a ranking of one board has a room to follow, and not with a keyword: each refetch would spend a search. */
export const followedBoard = (search: HotSearch): BoardSlug | undefined => (search.q === undefined ? search.board : undefined);

export const hotWindowLabel = (window: HotWindow): string => HOT_WINDOW_LABELS.find((entry) => entry.window === window)?.label ?? '';

/** The URL value of a sort: momentum, the default, stays out of it. */
export const sortSearch = (sort: HotSort): HotSort | undefined => (sort === DEFAULT_HOT_SORT ? undefined : sort);

/** The sort a Hot | Latest selection names, if any. */
export const sortFromSelection = (keys: ReadonlySet<string | number>): HotSort | undefined => hotSortSchema.safeParse([...keys][0]).data;

const listHeads: Readonly<Record<HotSort, string>> = { momentum: 'Most active threads', latest: 'Threads by latest post' };

/** The ranked list's accessible name: what orders it and over which window. */
export const hotListLabel = (sort: HotSort, window: HotWindow): string => `${listHeads[sort]}, ${hotWindowLabel(window).toLowerCase()}`;

export type BoardOption = { readonly slug: BoardSlug; readonly title: string };

/** The select's boards: the listed ones, plus the selected board by its slug when it is past them (the list is capped). */
export const boardOptions = (listed: readonly BoardOption[], selected: BoardSlug | undefined): readonly BoardOption[] =>
  selected === undefined || listed.some((option) => option.slug === selected) ? listed : [...listed, { slug: selected, title: selected }];
