import type { BoardSlug } from '@bot-2ch/domain/model';
import { MAX_QUERY_CHARS, boardSlugSchema } from '@bot-2ch/domain/schemas';

export type SearchParams = { readonly q?: string; readonly board?: BoardSlug };

/** The router parses `?q=2026` and `?q=true` as JSON: what was typed is the text. */
export const queryText = (value: unknown): string | undefined => {
  switch (typeof value) {
    case 'string':
      return value.trim();
    case 'number':
    case 'boolean':
      return String(value);
    default:
      return undefined;
  }
};

/** A query over the limit stays, so that the page can show it and say why it did not search; an invalid board is ignored. */
export const validateSearch = (raw: Record<string, unknown>): SearchParams => ({
  q: queryText(raw['q']),
  board: boardSlugSchema.safeParse(raw['board']).data,
});

/** Over the API's cap (design spec §6). */
export const isTooLong = (query: string): boolean => query.length > MAX_QUERY_CHARS;
