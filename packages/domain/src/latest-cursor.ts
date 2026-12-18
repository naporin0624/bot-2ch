import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { z } from 'zod';
import { ValidationError } from './errors';

// latest_posts paging: newest first by seq. A post written while paging gets a higher seq, so later pages
// (strictly below the cursor) never repeat or skip a row (specs/keyset-paging.qnt, the correctDesc instance).

export type LatestCursor = string & z.$brand<'LatestCursor'>;

const PREFIX = 'l1_';
const NUMBER36 = /^(0|[1-9a-z][0-9a-z]*)$/;

export const encodeLatestCursor = (seq: number): LatestCursor => `${PREFIX}${seq.toString(36)}` as LatestCursor;

export const decodeLatestCursor = (raw: string): Result<number, ValidationError> => {
  const body = raw.slice(PREFIX.length);
  const seq = Number.parseInt(body, 36);
  return raw.startsWith(PREFIX) && NUMBER36.test(body) && Number.isSafeInteger(seq) ? ok(seq) : err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]));
};

/** `rows` are the newest `limit + 1` rows below the cursor. */
export const latestPage = <T extends { readonly seq: number }>(rows: readonly T[], limit: number): { readonly items: readonly T[]; readonly nextCursor: LatestCursor | null } => {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last !== undefined ? encodeLatestCursor(last.seq) : null };
};
