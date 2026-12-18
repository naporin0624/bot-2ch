import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { z } from 'zod';
import { ValidationError } from './errors';

// get_mentions paging (specs/mentions.qnt). A poll reads newest first above `since`; its first page fixes the
// watermark (the top seq), which every cursor of the poll carries and which comes back as `next_since`.

export type MentionSince = string & z.$brand<'MentionSince'>;
export type MentionCursor = string & z.$brand<'MentionCursor'>;

/** Where a page reads: seq above `floor`, below `before` (none on the first page); `watermark` is fixed after it. */
export type MentionBounds = { readonly floor: number; readonly before: number | null; readonly watermark: number | null };

export type MentionPosition = { readonly before: number; readonly floor: number; readonly watermark: number };

export type MentionPage<T> = { readonly items: readonly T[]; readonly nextCursor: MentionCursor | null; readonly nextSince: MentionSince };

const SINCE_PREFIX = 'ms1_';
const CURSOR_PREFIX = 'mc1_';
const NUMBER36 = /^(0|[1-9a-z][0-9a-z]*)$/;

const invalid = (path: string): ValidationError => new ValidationError([{ path, message: 'invalid cursor' }]);

const parseBase36 = (text: string): number | undefined => {
  const value = Number.parseInt(text, 36);
  return NUMBER36.test(text) && Number.isSafeInteger(value) ? value : undefined;
};

export const encodeMentionSince = (seq: number): MentionSince => `${SINCE_PREFIX}${seq.toString(36)}` as MentionSince;

export const decodeMentionSince = (raw: string): Result<number, ValidationError> => {
  const seq = raw.startsWith(SINCE_PREFIX) ? parseBase36(raw.slice(SINCE_PREFIX.length)) : undefined;
  return seq === undefined ? err(invalid('since')) : ok(seq);
};

export const encodeMentionCursor = (position: MentionPosition): MentionCursor =>
  `${CURSOR_PREFIX}${[position.before, position.floor, position.watermark].map((value) => value.toString(36)).join('_')}` as MentionCursor;

const toPosition = (numbers: readonly (number | undefined)[]): MentionPosition | undefined => {
  const [before, floor, watermark, ...rest] = numbers;
  if (before === undefined || floor === undefined || watermark === undefined || rest.length > 0) return undefined;
  return { before, floor, watermark };
};

export const decodeMentionCursor = (raw: string): Result<MentionPosition, ValidationError> => {
  const position = raw.startsWith(CURSOR_PREFIX) ? toPosition(raw.slice(CURSOR_PREFIX.length).split('_').map(parseBase36)) : undefined;
  return position === undefined ? err(invalid('cursor')) : ok(position);
};

const BOTH = new ValidationError([{ path: 'since', message: 'pass either since (a new poll) or cursor (the next page of a poll), not both' }]);

/** A cursor continues its poll (it carries the floor); otherwise `since` (default 0) is the floor of a new poll. */
export const mentionBounds = (request: { readonly since?: MentionSince; readonly cursor?: MentionCursor }): Result<MentionBounds, ValidationError> => {
  if (request.cursor !== undefined) return request.since === undefined ? decodeMentionCursor(request.cursor) : err(BOTH);
  if (request.since === undefined) return ok({ floor: 0, before: null, watermark: null });
  return decodeMentionSince(request.since).map((floor) => ({ floor, before: null, watermark: null }));
};

/** `rows` are the newest `limit + 1` rows inside the bounds; the extra row only says that more exist. */
export const mentionPage = <T extends { readonly seq: number }>(rows: readonly T[], bounds: MentionBounds, limit: number): MentionPage<T> => {
  const items = rows.slice(0, limit);
  const watermark = bounds.watermark ?? rows[0]?.seq ?? bounds.floor;
  const last = items.at(-1);
  const more = rows.length > limit && last !== undefined;
  return {
    items,
    nextCursor: more ? encodeMentionCursor({ before: last.seq, floor: bounds.floor, watermark }) : null,
    nextSince: encodeMentionSince(watermark),
  };
};
