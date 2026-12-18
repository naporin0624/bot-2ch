import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { decodePageCursor, decodeUpdatesCursor, encodePageCursor, encodeUpdatesCursor } from './cursor';
import { ValidationError } from './errors';
import type { PageCursor, UpdatesCursor } from './model';

const badSince = err(new ValidationError([{ path: 'since', message: 'invalid cursor' }]));
const badCursor = err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]));

describe('updates cursor (get_updates since / next_since)', () => {
  it.each([0, 1, 35, 36, 1_000_000, Number.MAX_SAFE_INTEGER])('round-trips %d', (seq) => {
    expect(decodeUpdatesCursor(encodeUpdatesCursor(seq))).toEqual(ok(seq));
  });

  it.each<{ seq: number; expected: string }>([
    { seq: 0, expected: 'u1_0' },
    { seq: 35, expected: 'u1_z' },
    { seq: 36, expected: 'u1_10' },
  ])('encodes $seq as $expected', ({ seq, expected }) => {
    expect(encodeUpdatesCursor(seq)).toBe(expected);
  });

  it.each(['', 'u1_', 'u2_1', 'u1_-1', 'u1_1.5', 'u1_01', 'u1_A', 'xu1_1', 'u1_1x_', 'u1_1 ', 'u1_zzzzzzzzzzzz', 'p1_1_a'])('rejects %j', (raw) => {
    expect(decodeUpdatesCursor(raw)).toEqual(badSince);
  });
});

describe('page cursor (list_boards / list_threads)', () => {
  it.each<{ at: number; id: string }>([
    { at: 0, id: 'news' },
    { at: 1_700_000_000_000, id: '01J0000000000000000000THRD' },
    { at: 5, id: 'a-b-c' },
  ])('round-trips $at / $id', (key) => {
    expect(decodePageCursor(encodePageCursor(key))).toEqual(ok(key));
  });

  it('encodes the sort key in base 36', () => {
    expect(encodePageCursor({ at: 36, id: 'x' })).toBe('p1_10_x');
  });

  it.each(['', 'p1_', 'p1_10', 'p1_10_', 'p2_10_x', 'p1_-1_x', 'p1_01_x', 'p1_10_x_y', 'p1_10_x y', 'p1_A_x', 'xp1_1_a', 'u1_1', 'p1_zzzzzzzzzzzz_x'])('rejects %j', (raw) => {
    expect(decodePageCursor(raw)).toEqual(badCursor);
  });

  it('returns branded cursors', () => {
    const page: PageCursor = encodePageCursor({ at: 1, id: 'a' });
    const updates: UpdatesCursor = encodeUpdatesCursor(1);
    expect([page, updates]).toEqual(['p1_1_a', 'u1_1']);
  });
});
