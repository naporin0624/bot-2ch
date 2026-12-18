import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { decodeLatestCursor, encodeLatestCursor, latestPage } from './latest-cursor';

const badCursor = err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]));

describe('latest cursor', () => {
  it.each([0, 1, 36, Number.MAX_SAFE_INTEGER])('round-trips %d', (seq) => {
    expect(decodeLatestCursor(encodeLatestCursor(seq))).toEqual(ok(seq));
  });

  it('encodes the seq in base 36', () => {
    expect(encodeLatestCursor(36)).toBe('l1_10');
  });

  it.each(['', 'l1_', 'l1_01', 'l1_-1', 'l2_1', 'p1_1', 'l1_1_2', 'l1_A'])('rejects %j', (raw) => {
    expect(decodeLatestCursor(raw)).toEqual(badCursor);
  });
});

describe('latestPage', () => {
  const rows = (...seqs: number[]) => seqs.map((seq) => ({ seq }));

  it.each([
    { name: 'empty', rows: rows(), expected: { items: [], nextCursor: null } },
    { name: 'fits', rows: rows(9, 8), expected: { items: rows(9, 8), nextCursor: null } },
    { name: 'more: the cursor names the last item', rows: rows(9, 8, 7), expected: { items: rows(9, 8), nextCursor: 'l1_8' } },
  ])('$name', ({ rows: given, expected }) => {
    expect(latestPage(given, 2)).toEqual(expected);
  });

  it('names the last item of a longer page, and none for an empty one', () => {
    expect(latestPage(rows(9, 8, 7, 6), 3)).toEqual({ items: rows(9, 8, 7), nextCursor: 'l1_7' });
    expect(latestPage(rows(9), 0)).toEqual({ items: [], nextCursor: null });
  });
});
