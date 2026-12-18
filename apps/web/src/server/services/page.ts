import { decodePageCursor, encodePageCursor } from '@bot-2ch/domain/cursor';
import type { PageKey, PageOrder } from '@bot-2ch/domain/cursor';
import type { ValidationError } from '@bot-2ch/domain/errors';
import type { Page, PageCursor } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import type { Result } from 'neverthrow';

/** An absent cursor starts at the top; a present one must decode under the same order. */
export const readCursor = (cursor: PageCursor | undefined, order: PageOrder): Result<PageKey | undefined, ValidationError> => (cursor === undefined ? ok(undefined) : decodePageCursor(cursor, order));

/** `rows` holds up to size + 1 items: the extra one only says that another page follows. */
export const pageOf = <T>(rows: readonly T[], size: number, keyOf: (item: T) => PageKey, order: PageOrder): Page<T> => {
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > size && last !== undefined ? encodePageCursor(order, keyOf(last)) : null };
};
