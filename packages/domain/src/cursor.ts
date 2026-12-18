import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { ValidationError } from './errors';
import type { EpochMillis, PageCursor, SearchCursor, ThreadSort, UpdatesCursor } from './model';
import type { SearchSort, SortOrder } from './read-params';

// Opaque cursors. Clients pass them back unchanged; the version prefix lets the format change later.

/** Keyset position in a list: the sort key (last_posted_at / created_at) and the id that breaks ties. */
export type PageKey = { readonly at: EpochMillis; readonly id: string };

const UPDATES_PREFIX = 'u1_';
const PAGE_PREFIX = 'p2_';
const SEARCH_PREFIX = 's1_';
const NUMBER36 = /^(0|[1-9a-z][0-9a-z]*)$/;
const KEY_ID = /^[0-9A-Za-z-]+$/;

const invalid = (path: string): ValidationError => new ValidationError([{ path, message: 'invalid cursor' }]);

/** Canonical base-36 non-negative safe integer. */
const parseBase36 = (text: string): number | undefined => {
  const value = Number.parseInt(text, 36);
  return NUMBER36.test(text) && Number.isSafeInteger(value) ? value : undefined;
};

export const encodeUpdatesCursor = (seq: number): UpdatesCursor => `${UPDATES_PREFIX}${seq.toString(36)}` as UpdatesCursor;

export const decodeUpdatesCursor = (raw: string): Result<number, ValidationError> => {
  const seq = raw.startsWith(UPDATES_PREFIX) ? parseBase36(raw.slice(UPDATES_PREFIX.length)) : undefined;
  return seq === undefined ? err(invalid('since')) : ok(seq);
};

/** The order a page cursor was issued under; a cursor only continues the same order. */
export type PageOrder = { readonly sort: ThreadSort; readonly direction: SortOrder };

const sortTag = (sort: ThreadSort): string => {
  switch (sort) {
    case 'bump':
      return 'b';
    case 'new':
      return 'n';
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

const directionTag = (direction: SortOrder): string => {
  switch (direction) {
    case 'asc':
      return 'a';
    case 'desc':
      return 'd';
    default: {
      const _exhaustive: never = direction;
      return _exhaustive;
    }
  }
};

const pagePrefix = (order: PageOrder): string => `${PAGE_PREFIX}${sortTag(order.sort)}${directionTag(order.direction)}_`;

export const encodePageCursor = (order: PageOrder, key: PageKey): PageCursor => `${pagePrefix(order)}${key.at.toString(36)}_${key.id}` as PageCursor;

export const decodePageCursor = (raw: string, order: PageOrder): Result<PageKey, ValidationError> => {
  const prefix = pagePrefix(order);
  const body = raw.slice(prefix.length);
  const separator = body.indexOf('_');
  const at = parseBase36(body.slice(0, separator));
  const id = body.slice(separator + 1);
  if (!raw.startsWith(prefix) || separator === -1 || at === undefined || !KEY_ID.test(id)) return err(invalid('cursor'));
  return ok({ at, id });
};

/** Where a search page stopped: the post's seq, and for relevance its score before it. */
export type SearchAfter = { readonly kind: 'seq'; readonly seq: number } | { readonly kind: 'score'; readonly score: number; readonly seq: number };

const searchTag = (sort: SearchSort): string => {
  switch (sort) {
    case 'relevance':
      return 'r';
    case 'new':
      return 'n';
    case 'old':
      return 'o';
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

const searchPrefix = (sort: SearchSort): string => `${SEARCH_PREFIX}${searchTag(sort)}_`;

/** `score` is kept only for relevance; new / old continue from the seq alone. */
export const encodeSearchCursor = (sort: SearchSort, last: { readonly score: number; readonly seq: number }): SearchCursor => {
  const seq = last.seq.toString(36);
  return `${searchPrefix(sort)}${sort === 'relevance' ? `${last.score.toString(36)}_${seq}` : seq}` as SearchCursor;
};

const isNumber = (value: number | undefined): value is number => value !== undefined;

const parseNumbers = (text: string): readonly number[] | undefined => {
  const parsed = text.split('_').map(parseBase36);
  const numbers = parsed.filter(isNumber);
  return numbers.length === parsed.length ? numbers : undefined;
};

const toSearchAfter = (sort: SearchSort, numbers: readonly number[]): SearchAfter | undefined => {
  const [first, second, ...rest] = numbers;
  if (first === undefined || rest.length > 0) return undefined;
  if (sort === 'relevance') return second === undefined ? undefined : { kind: 'score', score: first, seq: second };
  return second === undefined ? { kind: 'seq', seq: first } : undefined;
};

export const decodeSearchCursor = (raw: string, sort: SearchSort): Result<SearchAfter, ValidationError> => {
  const prefix = searchPrefix(sort);
  const numbers = raw.startsWith(prefix) ? parseNumbers(raw.slice(prefix.length)) : undefined;
  const after = numbers === undefined ? undefined : toSearchAfter(sort, numbers);
  return after === undefined ? err(invalid('cursor')) : ok(after);
};
