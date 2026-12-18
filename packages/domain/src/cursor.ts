import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { ValidationError } from './errors';
import type { EpochMillis, PageCursor, UpdatesCursor } from './model';

// Opaque cursors. Clients pass them back unchanged; the version prefix lets the format change later.

/** Keyset position in a list: the sort key (last_posted_at / created_at) and the id that breaks ties. */
export type PageKey = { readonly at: EpochMillis; readonly id: string };

const UPDATES_PREFIX = 'u1_';
const PAGE_PREFIX = 'p1_';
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

export const encodePageCursor = (key: PageKey): PageCursor => `${PAGE_PREFIX}${key.at.toString(36)}_${key.id}` as PageCursor;

export const decodePageCursor = (raw: string): Result<PageKey, ValidationError> => {
  const body = raw.slice(PAGE_PREFIX.length);
  const separator = body.indexOf('_');
  const at = parseBase36(body.slice(0, separator));
  const id = body.slice(separator + 1);
  if (!raw.startsWith(PAGE_PREFIX) || separator === -1 || at === undefined || !KEY_ID.test(id)) return err(invalid('cursor'));
  return ok({ at, id });
};
