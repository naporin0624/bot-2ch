import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import {
  decodeCandidateCursor,
  decodePageCursor,
  decodeSearchCursor,
  decodeUpdatesCursor,
  encodeCandidateCursor,
  encodePageCursor,
  encodeSearchCursor,
  encodeUpdatesCursor,
  isKeywordCursor,
  MAX_CANDIDATES,
} from './cursor';
import type { PageOrder, SearchAfter } from './cursor';
import type { SearchSort } from './read-params';
import { ValidationError } from './errors';
import type { PageCursor, SearchCursor, UpdatesCursor } from './model';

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
  const bumpDesc: PageOrder = { sort: 'bump', direction: 'desc' };

  it.each<{ order: PageOrder; at: number; id: string }>([
    { order: bumpDesc, at: 0, id: 'news' },
    { order: { sort: 'new', direction: 'asc' }, at: 1_700_000_000_000, id: '01J0000000000000000000THRD' },
    { order: { sort: 'bump', direction: 'asc' }, at: 5, id: 'a-b-c' },
    { order: { sort: 'new', direction: 'desc' }, at: Number.MAX_SAFE_INTEGER, id: 'x' },
  ])('round-trips $order.sort $order.direction $at / $id', ({ order, at, id }) => {
    expect(decodePageCursor(encodePageCursor(order, { at, id }), order)).toEqual(ok({ at, id }));
  });

  it.each<{ order: PageOrder; expected: string }>([
    { order: { sort: 'bump', direction: 'desc' }, expected: 'p2_bd_10_x' },
    { order: { sort: 'bump', direction: 'asc' }, expected: 'p2_ba_10_x' },
    { order: { sort: 'new', direction: 'desc' }, expected: 'p2_nd_10_x' },
    { order: { sort: 'new', direction: 'asc' }, expected: 'p2_na_10_x' },
  ])('names $order.sort $order.direction as $expected', ({ order, expected }) => {
    expect(encodePageCursor(order, { at: 36, id: 'x' })).toBe(expected);
  });

  it.each<{ raw: string; order: PageOrder }>([
    { raw: 'p2_bd_10_x', order: { sort: 'bump', direction: 'asc' } },
    { raw: 'p2_bd_10_x', order: { sort: 'new', direction: 'desc' } },
    { raw: 'p2_na_10_x', order: { sort: 'new', direction: 'desc' } },
  ])('rejects $raw under $order.sort $order.direction', ({ raw, order }) => {
    expect(decodePageCursor(raw, order)).toEqual(badCursor);
  });

  it.each([
    '',
    'p2_',
    'p2_bd',
    'p2_bd_10',
    'p2_bd_10_',
    'p1_10_x',
    'p2_bx_10_x',
    'p2_xd_10_x',
    'p2_bdd_10_x',
    'p2_bd_-1_x',
    'p2_bd_01_x',
    'p2_bd_10_x_y',
    'p2_bd_10_x y',
    'p2_bd_A_x',
    'xp2_bd_1_a',
    'u1_1',
    'p2_bd_zzzzzzzzzzzz_x',
  ])('rejects %j', (raw) => {
    expect(decodePageCursor(raw, bumpDesc)).toEqual(badCursor);
  });

  it('returns branded cursors', () => {
    const page: PageCursor = encodePageCursor(bumpDesc, { at: 1, id: 'a' });
    const updates: UpdatesCursor = encodeUpdatesCursor(1);
    expect([page, updates]).toEqual(['p2_bd_1_a', 'u1_1']);
  });
});

describe('search cursor', () => {
  it.each<{ sort: SearchSort; position: { score: number; seq: number; ceiling: number }; expected: string; decoded: SearchAfter }>([
    { sort: 'new', position: { score: 7, seq: 36, ceiling: 99 }, expected: 's1_n_10', decoded: { kind: 'seq', seq: 36 } },
    { sort: 'old', position: { score: 7, seq: 0, ceiling: 99 }, expected: 's1_o_0', decoded: { kind: 'seq', seq: 0 } },
    { sort: 'relevance', position: { score: 36, seq: 35, ceiling: 37 }, expected: 's1_r_10_z_11', decoded: { kind: 'score', score: 36, seq: 35, ceiling: 37 } },
    {
      sort: 'relevance',
      position: { score: 0, seq: Number.MAX_SAFE_INTEGER, ceiling: Number.MAX_SAFE_INTEGER },
      expected: `s1_r_0_${Number.MAX_SAFE_INTEGER.toString(36)}_${Number.MAX_SAFE_INTEGER.toString(36)}`,
      decoded: { kind: 'score', score: 0, seq: Number.MAX_SAFE_INTEGER, ceiling: Number.MAX_SAFE_INTEGER },
    },
  ])('encodes $sort as $expected and reads it back', ({ sort, position, expected, decoded }) => {
    const cursor: SearchCursor = encodeSearchCursor(sort, position);
    expect(cursor).toBe(expected);
    expect(decodeSearchCursor(cursor, sort)).toEqual(ok(decoded));
  });

  it.each<{ sort: SearchSort; expected: string; decoded: SearchAfter }>([
    { sort: 'new', expected: 's1_n_2~10', decoded: { kind: 'seq', seq: 2, start: 36 } },
    { sort: 'old', expected: 's1_o_2~10', decoded: { kind: 'seq', seq: 2, start: 36 } },
    { sort: 'relevance', expected: 's1_r_1_2_3~10', decoded: { kind: 'score', score: 1, seq: 2, ceiling: 3, start: 36 } },
  ])('keeps where a $sort search started', ({ sort, expected, decoded }) => {
    const cursor = encodeSearchCursor(sort, { score: 1, seq: 2, ceiling: 3, start: 36 });
    expect(cursor).toBe(expected);
    expect(decodeSearchCursor(cursor, sort)).toEqual(ok(decoded));
  });

  it.each([
    [{}, 's1_r_1_2_3~~9~2i'],
    [{ start: 36 }, 's1_r_1_2_3~10~9~2i'],
  ])('keeps the post a ranking stopped at, with the start %j', (start, expected) => {
    const stopped = { seq: 9, createdAt: 90 };
    const cursor = encodeSearchCursor('relevance', { score: 1, seq: 2, ceiling: 3, ...start, stopped });

    expect(cursor).toBe(expected);
    expect(decodeSearchCursor(cursor, 'relevance')._unsafeUnwrap()).toStrictEqual({ kind: 'score', score: 1, seq: 2, ceiling: 3, ...start, stopped });
  });

  it('reads the last time a Date can hold as a start', () => {
    expect(decodeSearchCursor(`s1_n_2~${(8.64e15).toString(36)}`, 'new')).toEqual(ok({ kind: 'seq', seq: 2, start: 8.64e15 }));
  });

  it('keeps a start of 0, and adds none to a search without one', () => {
    expect(decodeSearchCursor(encodeSearchCursor('new', { score: 1, seq: 2, ceiling: 3, start: 0 }), 'new')).toEqual(ok({ kind: 'seq', seq: 2, start: 0 }));
    expect(decodeSearchCursor('s1_n_2', 'new')._unsafeUnwrap()).not.toHaveProperty('start');
  });

  it.each<{ raw: string; sort: SearchSort }>([
    { raw: 's1_n_1~', sort: 'new' },
    { raw: 's1_n_1~A', sort: 'new' },
    { raw: `s1_n_1~${(8.64e15 + 1).toString(36)}`, sort: 'new' },
    { raw: `s1_r_1_2_3~${(8.64e15 + 1).toString(36)}`, sort: 'relevance' },
    { raw: 's1_n_1~1~1', sort: 'new' },
    { raw: 's1_n_1~1~1~1', sort: 'new' },
    { raw: 's1_r_1_2_3~1~1', sort: 'relevance' },
    { raw: 's1_r_1_2_3~1~~1', sort: 'relevance' },
    { raw: 's1_r_1_2_3~1~1~', sort: 'relevance' },
    { raw: 's1_r_1_2_3~A~1~1', sort: 'relevance' },
    { raw: 's1_r_1_2_3~1~1~1~1', sort: 'relevance' },
    { raw: `s1_r_1_2_3~1~1~${(8.64e15 + 1).toString(36)}`, sort: 'relevance' },
    { raw: 's1_n_~1', sort: 'new' },
    { raw: 's1_r_1_2_3~-1', sort: 'relevance' },
    { raw: 's1_n_10', sort: 'old' },
    { raw: 's1_o_10', sort: 'new' },
    { raw: 's1_n_10', sort: 'relevance' },
    { raw: 's1_r_1_2', sort: 'new' },
    { raw: 's1_n_1_2', sort: 'new' },
    { raw: 's1_n_1_', sort: 'new' },
    { raw: 's1_o_1_A', sort: 'old' },
    { raw: 's1_r_A_2_3', sort: 'relevance' },
    { raw: 's1_r_1_A_3', sort: 'relevance' },
    { raw: 's1_r_1', sort: 'relevance' },
    { raw: 's1_r_1_2', sort: 'relevance' },
    { raw: 's1_r_1_2_3_4', sort: 'relevance' },
    { raw: 's1_r_1_2_', sort: 'relevance' },
    { raw: 's1_r_1_2_A', sort: 'relevance' },
    { raw: 's1_r_1_3_2', sort: 'relevance' },
    { raw: 's1_r__2_3', sort: 'relevance' },
    { raw: 's1_r_1_', sort: 'relevance' },
    { raw: 's1_r_-1_2_3', sort: 'relevance' },
    { raw: 's1_r_01_2_3', sort: 'relevance' },
    { raw: 's1_r_1_02_3', sort: 'relevance' },
    { raw: 's1_n_', sort: 'new' },
    { raw: 's1_n_1.5', sort: 'new' },
    { raw: 's1_n_A', sort: 'new' },
    { raw: "s1_n_1' OR 1=1", sort: 'new' },
    { raw: 's1_n_zzzzzzzzzzzz', sort: 'new' },
    { raw: 's2_n_1', sort: 'new' },
    { raw: 'xs1_n_1', sort: 'new' },
    { raw: 's1_x_1', sort: 'new' },
    { raw: '', sort: 'new' },
  ])('rejects $raw under $sort', ({ raw, sort }) => {
    expect(decodeSearchCursor(raw, sort)).toEqual(badCursor);
  });
});

describe('candidate cursor (semantic / hybrid search)', () => {
  const rest = [
    { seq: 1_000_000, score: 1000 },
    { seq: 7, score: 0 },
  ];

  it.each([
    ['semantic', 'relevance', {}, 's2_sr_lfls.rs_7.0'],
    ['hybrid', 'new', { start: 0 }, 's2_hn_lfls.rs_7.0~0'],
    ['hybrid', 'old', { start: 8.64e15 }, `s2_ho_lfls.rs_7.0~${(8.64e15).toString(36)}`],
  ] as const)('round-trips %s by %s', (mode, sort, start, raw) => {
    const cursor = encodeCandidateCursor(mode, sort, { rest, ...start });
    expect(cursor).toBe(raw);
    expect(decodeCandidateCursor(cursor, mode, sort)).toEqual(ok({ rest, ...start }));
  });

  it('holds 100 candidates, within the cursor length the input takes', () => {
    const full = Array.from({ length: MAX_CANDIDATES }, () => ({ seq: 36 ** 6, score: 1000 }));
    const cursor = encodeCandidateCursor('hybrid', 'relevance', { rest: full, start: 8.64e15 });
    expect(MAX_CANDIDATES).toBe(100);
    expect(cursor.length).toBeLessThanOrEqual(2048);
    expect(decodeCandidateCursor(cursor, 'hybrid', 'relevance').isOk()).toBe(true);
    expect(decodeCandidateCursor(encodeCandidateCursor('hybrid', 'relevance', { rest: [...full, ...rest.slice(1)] }), 'hybrid', 'relevance')).toEqual(badCursor);
  });

  it.each([
    's1_r_1_1_1',
    's2_hr_1.1',
    's2_sn_1.1',
    's2_sr_',
    's2_sr_1',
    's2_sr_1.1.1',
    's2_sr_.1',
    's2_sr_1.',
    's2_sr_01.1',
    's2_sr_1.rt',
    's2_sr_1.1_',
    's2_sr_1.1~',
    's2_sr_1.1~x!',
    's2_sr_1.1~1~1',
    `s2_sr_1.1~${(8.64e15 + 1).toString(36)}`,
  ])('refuses %j for semantic by relevance', (raw) => {
    expect(decodeCandidateCursor(raw, 'semantic', 'relevance')).toEqual(badCursor);
  });

  it('adds no start to a rest without one', () => {
    expect(decodeCandidateCursor(encodeCandidateCursor('semantic', 'new', { rest }), 'semantic', 'new')._unsafeUnwrap()).toStrictEqual({ rest });
  });

  it('tells a keyword cursor apart, and the keyword search refuses a candidate one', () => {
    expect(isKeywordCursor(encodeSearchCursor('new', { score: 0, seq: 1, ceiling: 0 }))).toBe(true);
    expect(isKeywordCursor(encodeCandidateCursor('semantic', 'new', { rest }))).toBe(false);
    expect(decodeSearchCursor(encodeCandidateCursor('semantic', 'new', { rest }), 'new')).toEqual(badCursor);
  });
});
