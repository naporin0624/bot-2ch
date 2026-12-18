import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { z } from 'zod';
import { ValidationError } from './errors';
import { windowMs } from './hot';
import type { HotCandidate, HotSort, HotWindow } from './hot';
import type { EpochMillis } from './model';

// hot_threads paging (specs/hot-paging.qnt): the first page fixes the window's end and the cursor carries it, so
// later pages rank the same posts. The sort and the window are in the prefix: a cursor only continues its own order.
// A cursor whose window has not ended yet, or whose key lies outside its window, was not made by a page: reject it.

export type HotCursor = string & z.$brand<'HotCursor'>;

export type HotOrder = { readonly sort: HotSort; readonly window: HotWindow };

/** The last key a page returned, in the order's own fields. */
export type HotAfter =
  | { readonly kind: 'momentum'; readonly count: number; readonly lastPostedAt: EpochMillis; readonly id: string }
  | { readonly kind: 'latest'; readonly lastPostedAt: EpochMillis; readonly id: string };

export type HotPosition = { readonly until: EpochMillis; readonly after: HotAfter };

const VERSION = 'h1_';
const NUMBER36 = /^(0|[1-9a-z][0-9a-z]*)$/;
const KEY_ID = /^[0-9A-Za-z-]+$/;

const sortTag = (sort: HotSort): string => {
  switch (sort) {
    case 'momentum':
      return 'm';
    case 'latest':
      return 'l';
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

const windowTag = (window: HotWindow): string => {
  switch (window) {
    case '1h':
      return 'h';
    case '24h':
      return 'd';
    case '7d':
      return 'w';
    default: {
      const _exhaustive: never = window;
      return _exhaustive;
    }
  }
};

const prefixOf = (order: HotOrder): string => `${VERSION}${sortTag(order.sort)}${windowTag(order.window)}_`;

const keyNumbers = (sort: HotSort, last: HotCandidate): readonly number[] => (sort === 'momentum' ? [last.count, last.lastPostedAt] : [last.lastPostedAt]);

export const encodeHotCursor = (order: HotOrder, until: EpochMillis, last: HotCandidate): HotCursor =>
  `${prefixOf(order)}${[until, ...keyNumbers(order.sort, last)].map((n) => n.toString(36)).join('_')}_${last.id}` as HotCursor;

const parseBase36 = (text: string): number | undefined => {
  const value = Number.parseInt(text, 36);
  return NUMBER36.test(text) && Number.isSafeInteger(value) ? value : undefined;
};

const toAfter = (sort: HotSort, numbers: readonly (number | undefined)[], id: string): HotAfter | undefined => {
  if (sort === 'momentum') {
    const [count, lastPostedAt, ...rest] = numbers;
    return count === undefined || lastPostedAt === undefined || rest.length > 0 ? undefined : { kind: 'momentum', count, lastPostedAt, id };
  }
  const [lastPostedAt, ...rest] = numbers;
  return lastPostedAt === undefined || rest.length > 0 ? undefined : { kind: 'latest', lastPostedAt, id };
};

const toPosition = (order: HotOrder, body: string): HotPosition | undefined => {
  const cut = body.lastIndexOf('_');
  const id = body.slice(cut + 1);
  const [until, ...numbers] = body.slice(0, cut).split('_').map(parseBase36);
  const after = KEY_ID.test(id) ? toAfter(order.sort, numbers, id) : undefined;
  return until === undefined || after === undefined ? undefined : { until, after };
};

const isPageOf = (position: HotPosition, window: HotWindow, now: EpochMillis): boolean =>
  position.until <= now && position.after.lastPostedAt <= position.until && position.after.lastPostedAt >= position.until - windowMs(window);

export const decodeHotCursor = (raw: string, order: HotOrder, now: EpochMillis): Result<HotPosition, ValidationError> => {
  const prefix = prefixOf(order);
  const parsed = raw.startsWith(prefix) ? toPosition(order, raw.slice(prefix.length)) : undefined;
  const position = parsed !== undefined && isPageOf(parsed, order.window, now) ? parsed : undefined;
  return position === undefined ? err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])) : ok(position);
};

/** `rows` are the first `limit + 1` threads beyond the cursor, ranked over the window ending at `until`. */
export const hotPage = <T extends HotCandidate>(rows: readonly T[], limit: number, order: HotOrder, until: EpochMillis): { readonly items: readonly T[]; readonly nextCursor: HotCursor | null } => {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last !== undefined ? encodeHotCursor(order, until, last) : null };
};
