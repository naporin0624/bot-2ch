import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { decodeMentionCursor, decodeMentionSince, encodeMentionCursor, encodeMentionSince, mentionBounds, mentionPage } from './mention-feed';
import type { MentionCursor, MentionSince } from './mention-feed';

const badCursor = err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]));
const badSince = err(new ValidationError([{ path: 'since', message: 'invalid cursor' }]));

describe('mention since (next_since)', () => {
  it.each([0, 1, 36, Number.MAX_SAFE_INTEGER])('round-trips %d', (seq) => {
    expect(decodeMentionSince(encodeMentionSince(seq))).toEqual(ok(seq));
  });

  it('encodes in base 36', () => {
    expect(encodeMentionSince(36)).toBe('ms1_10');
  });

  it.each(['', 'ms1_', 'ms1_01', 'ms1_-1', 'ms1_A', 'ms2_1', 'u1_1', 'ms1_1_2', 'ms1_zzzzzzzzzzzz'])('rejects %j', (raw) => {
    expect(decodeMentionSince(raw)).toEqual(badSince);
  });
});

describe('mention cursor (next_cursor)', () => {
  it.each([
    { before: 5, floor: 0, watermark: 9 },
    { before: 1, floor: 1, watermark: 1 },
    { before: 1_000_000, floor: 36, watermark: 2_000_000 },
  ])('round-trips %o', (position) => {
    expect(decodeMentionCursor(encodeMentionCursor(position))).toEqual(ok(position));
  });

  it('encodes before, floor and watermark in base 36', () => {
    expect(encodeMentionCursor({ before: 36, floor: 1, watermark: 71 })).toBe('mc1_10_1_1z');
  });

  it.each(['', 'mc1_', 'mc1_1_2', 'mc1_1_2_3_4', 'mc1_1__3', 'mc1_01_1_1', 'mc2_1_2_3', 'ms1_1', 'mc1_1_2_X', 'xmc1_1_2_3'])('rejects %j', (raw) => {
    expect(decodeMentionCursor(raw)).toEqual(badCursor);
  });
});

describe('mentionBounds', () => {
  it.each<{ name: string; since?: string; cursor?: string; expected: unknown }>([
    { name: 'first poll', expected: ok({ floor: 0, before: null, watermark: null }) },
    { name: 'a later poll', since: 'ms1_a', expected: ok({ floor: 10, before: null, watermark: null }) },
    { name: 'a later page', cursor: 'mc1_5_1_9', expected: ok({ floor: 1, before: 5, watermark: 9 }) },
    {
      name: 'a cursor with a since: ambiguous, refused',
      since: 'ms1_3',
      cursor: 'mc1_5_1_9',
      expected: err(new ValidationError([{ path: 'since', message: 'pass either since (a new poll) or cursor (the next page of a poll), not both' }])),
    },
    { name: 'a bad since', since: 'nope', expected: badSince },
    { name: 'a bad cursor', cursor: 'nope', expected: badCursor },
  ])('$name', ({ since, cursor, expected }) => {
    expect(mentionBounds({ ...(since === undefined ? {} : { since: since as MentionSince }), ...(cursor === undefined ? {} : { cursor: cursor as MentionCursor }) })).toEqual(expected);
  });
});

describe('mentionPage', () => {
  const rows = (...seqs: number[]) => seqs.map((seq) => ({ seq }));

  it.each<{ name: string; bounds: { floor: number; before: number | null; watermark: number | null }; rows: readonly { seq: number }[]; expected: unknown }>([
    { name: 'nothing new keeps the floor', bounds: { floor: 4, before: null, watermark: null }, rows: [], expected: { items: [], nextCursor: null, nextSince: 'ms1_4' } },
    { name: 'a first page that fits', bounds: { floor: 0, before: null, watermark: null }, rows: rows(9, 7), expected: { items: rows(9, 7), nextCursor: null, nextSince: 'ms1_9' } },
    {
      name: 'a first page with more: the top is the watermark',
      bounds: { floor: 2, before: null, watermark: null },
      rows: rows(9, 7, 5),
      expected: { items: rows(9, 7), nextCursor: 'mc1_7_2_9', nextSince: 'ms1_9' },
    },
    { name: 'a later page keeps the watermark', bounds: { floor: 2, before: 7, watermark: 9 }, rows: rows(5, 4, 3), expected: { items: rows(5, 4), nextCursor: 'mc1_4_2_9', nextSince: 'ms1_9' } },
    { name: 'the last page', bounds: { floor: 2, before: 4, watermark: 9 }, rows: rows(3), expected: { items: rows(3), nextCursor: null, nextSince: 'ms1_9' } },
    { name: 'an empty later page', bounds: { floor: 2, before: 4, watermark: 9 }, rows: [], expected: { items: [], nextCursor: null, nextSince: 'ms1_9' } },
  ])('$name', ({ bounds, rows: given, expected }) => {
    expect(mentionPage(given, bounds, 2)).toEqual(expected);
  });

  it('names the last item of a longer page, and none for an empty one', () => {
    expect(mentionPage(rows(9, 8, 7, 6), { floor: 0, before: null, watermark: null }, 3)).toEqual({ items: rows(9, 8, 7), nextCursor: 'mc1_7_0_9', nextSince: 'ms1_9' });
    expect(mentionPage(rows(9), { floor: 0, before: null, watermark: null }, 0)).toEqual({ items: [], nextCursor: null, nextSince: 'ms1_9' });
  });
});
