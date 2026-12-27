import { MAX_PAGE_BODY_CHARS, MAX_WHOLE_BODY_CHARS } from '@bot-2ch/domain/limits';
import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import type { ChangeRow, PostRecord } from '../../repositories/ports';
import { visibleRecord } from '../write.fixture';
import { ValidationError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import {
  CALLS_PAGE,
  countChanges,
  cutToThreads,
  DEFAULT_WINDOW_POSTS,
  groupChanges,
  hasMoreOf,
  MAX_POSTERS,
  MAX_WINDOW_POSTS,
  nextAfterOf,
  nextBeforeOf,
  nextCallsOf,
  nextSeqOf,
  nextSinceOf,
  planBodies,
  planRead,
  postersOf,
  toRange,
} from './window';
import type { MentionRow } from '../../repositories/ports';

const no = (n: number) => n as PostNo;

describe('toRange', () => {
  it.each([
    [{ kind: 'after' }, undefined, { from: 1, to: 1000, limit: DEFAULT_WINDOW_POSTS, fromEnd: false }],
    [{ kind: 'after', after: no(10) }, 5, { from: 11, to: 1000, limit: 5, fromEnd: false }],
    [{ kind: 'after', after: no(10), until: no(20) }, 5, { from: 11, to: 20, limit: 5, fromEnd: false }],
    [{ kind: 'before', before: no(10) }, 5, { from: 1, to: 9, limit: 5, fromEnd: true }],
    [{ kind: 'around', around: no(10) }, 5, { from: 8, to: 1000, limit: 5, fromEnd: false }],
    [{ kind: 'around', around: no(10) }, 4, { from: 8, to: 1000, limit: 4, fromEnd: false }],
    [{ kind: 'around', around: no(2) }, 10, { from: 1, to: 1000, limit: 10, fromEnd: false }],
    [{ kind: 'tail' }, 7, { from: 1, to: 1000, limit: 7, fromEnd: true }],
    [{ kind: 'tail' }, 1000, { from: 1, to: 1000, limit: MAX_WINDOW_POSTS, fromEnd: true }],
    [{ kind: 'tail' }, MAX_WINDOW_POSTS, { from: 1, to: 1000, limit: MAX_WINDOW_POSTS, fromEnd: true }],
  ] as const)('%j limit %s → %j', (window, limit, range) => {
    expect(toRange(window, limit)).toEqual(range);
  });

  it('defaults to 50 posts, at most 100', () => {
    expect([DEFAULT_WINDOW_POSTS, MAX_WINDOW_POSTS]).toEqual([50, 100]);
  });
});

const deleted = (n: number): PostRecord => ({ threadID: 'T' as ThreadID, no: no(n), createdAt: 0, state: { kind: 'deleted', deletedAt: 1, reason: 'x' } });

describe('planBodies', () => {
  it('keeps each body of at most max_chars whole, however many there are', () => {
    const records = [visibleRecord(1, 'aaaaa'), visibleRecord(2, 'bbbbbbbbbb'), visibleRecord(3, 'ccccc'), visibleRecord(4, 'dd')];

    expect([...planBodies(records, 5)]).toEqual([1, 3, 4]);
    expect([...planBodies(records, 4)]).toEqual([4]);
    expect([...planBodies(records, 10)]).toEqual([1, 2, 3, 4]);
  });

  it('counts code points', () => {
    expect([...planBodies([visibleRecord(1, '😀😀')], 2)]).toEqual([1]);
    expect([...planBodies([visibleRecord(1, '😀😀')], 1)]).toEqual([]);
  });

  it('measures the plain text, not the source', () => {
    expect([...planBodies([visibleRecord(1, 'aaaaaaaaaa', undefined, 2), visibleRecord(2, 'bb', undefined, 10)], 5)]).toEqual([1]);
  });

  const sized = (n: number, bodyChars: number): PostRecord => {
    const record = visibleRecord(n, 'ab');
    return record.state.kind === 'visible' ? { ...record, state: { ...record.state, bodyChars } } : record;
  };

  it('does not read a body over MAX_WHOLE_BODY_CHARS whole, however short its text', () => {
    expect([...planBodies([sized(1, MAX_WHOLE_BODY_CHARS), sized(2, MAX_WHOLE_BODY_CHARS + 1)], Number.POSITIVE_INFINITY)]).toEqual([1]);
  });

  it('keeps sources of at most MAX_PAGE_BODY_CHARS together, in reading order', () => {
    const full = [4, 3, 2, 1].map((n) => sized(n, MAX_PAGE_BODY_CHARS / 4));

    expect([...planBodies(full, 2)]).toEqual([4, 3, 2, 1]);
    expect([...planBodies([...full, sized(5, 1)], 2)]).toEqual([4, 3, 2, 1]);
  });

  it('passes over a body that no longer fits and keeps a later one that does', () => {
    const third = MAX_WHOLE_BODY_CHARS;
    const records = [sized(1, third), sized(2, third), sized(3, third), sized(4, third - 1), sized(5, 2), sized(6, 1)];

    expect([...planBodies(records, 2)]).toEqual([1, 2, 3, 4, 6]);
  });

  it('skips deleted posts', () => {
    expect([...planBodies([deleted(1), visibleRecord(2, 'ab')], 2)]).toEqual([2]);
  });
});

describe('nextAfterOf', () => {
  it.each([
    [[], 5, null],
    [[visibleRecord(3)], 5, 3],
    [[visibleRecord(5)], 5, null],
    [[visibleRecord(4), visibleRecord(5)], 6, 5],
  ])('%#', (records, postCount, next) => {
    expect(nextAfterOf(records, postCount)).toBe(next);
  });
});

const row = (seq: number, thread: string, n: number, trip: string | null = null, live = true): ChangeRow => ({
  seq,
  threadID: thread as ThreadID,
  board: 'b' as BoardSlug,
  title: `t-${thread}`,
  no: no(n),
  trip: trip as Trip | null,
  live,
});

describe('groupChanges', () => {
  it('counts posts per thread and orders by the latest activity', () => {
    expect(groupChanges([row(1, 'A', 3), row(2, 'B', 1), row(3, 'A', 4), row(4, 'C', 9)])).toEqual([
      { threadID: 'C', board: 'b', title: 't-C', lastNo: 9, newCount: 1, posters: [{ trip: null, count: 1 }], postersOmitted: 0 },
      { threadID: 'A', board: 'b', title: 't-A', lastNo: 4, newCount: 2, posters: [{ trip: null, count: 2 }], postersOmitted: 0 },
      { threadID: 'B', board: 'b', title: 't-B', lastNo: 1, newCount: 1, posters: [{ trip: null, count: 1 }], postersOmitted: 0 },
    ]);
  });

  it('puts each thread its own posters, and counts a deleted post in newCount only', () => {
    const [first, second] = groupChanges([row(1, 'A', 1, 'AAAAAAAAAA'), row(2, 'A', 2, 'BBBBBBBBBB', false), row(3, 'B', 1, 'CCCCCCCCCC')]);

    expect([first?.posters, first?.newCount, second?.posters, second?.newCount]).toEqual([[{ trip: 'CCCCCCCCCC', count: 1 }], 1, [{ trip: 'AAAAAAAAAA', count: 1 }], 2]);
  });

  it('is empty without rows', () => {
    expect(groupChanges([])).toEqual([]);
  });
});

describe('nextSeqOf', () => {
  it.each([
    [[], 2, 9, 9],
    [[row(3, 'A', 1)], 2, 9, 9],
    [[row(3, 'A', 1), row(5, 'A', 2)], 2, 9, 5],
    [[row(3, 'A', 1), row(5, 'A', 2)], 3, 9, 9],
    [[], 0, 4, 4],
    [[row(3, 'A', 1), row(5, 'A', 2), row(6, 'B', 1)], 3, 9, 6],
  ])('%#', (rows, limit, maxSeq, next) => {
    expect(nextSeqOf(rows, limit, maxSeq)).toBe(next);
  });
});

const tooForward = err(new ValidationError([{ path: 'order', message: 'order desc pages backwards: use before_no (after_no / after / until read forwards)' }]));

describe('planRead (window × order)', () => {
  it.each([
    [{ kind: 'after' }, 'asc', 5, ok({ from: 1, to: 1000, limit: 5, fromEnd: false, order: 'asc' })],
    [{ kind: 'after', after: no(10) }, 'asc', 5, ok({ from: 11, to: 1000, limit: 5, fromEnd: false, order: 'asc' })],
    [{ kind: 'before', before: no(10) }, 'asc', 5, ok({ from: 1, to: 9, limit: 5, fromEnd: true, order: 'asc' })],
    [{ kind: 'tail' }, 'asc', undefined, ok({ from: 1, to: 1000, limit: 50, fromEnd: true, order: 'asc' })],
    [{ kind: 'after' }, 'desc', 5, ok({ from: 1, to: 1000, limit: 5, fromEnd: true, order: 'desc' })],
    [{ kind: 'tail' }, 'desc', 5, ok({ from: 1, to: 1000, limit: 5, fromEnd: true, order: 'desc' })],
    [{ kind: 'before', before: no(10) }, 'desc', 5, ok({ from: 1, to: 9, limit: 5, fromEnd: true, order: 'desc' })],
    [{ kind: 'around', around: no(10) }, 'desc', 5, ok({ from: 8, to: 1000, limit: 5, fromEnd: false, order: 'desc' })],
    [{ kind: 'after', after: no(10) }, 'desc', 5, tooForward],
    [{ kind: 'after', until: no(10) }, 'desc', 5, tooForward],
    [{ kind: 'after', after: no(1), until: no(10) }, 'desc', 5, tooForward],
  ] as const)('%j %s limit %s', (window, order, limit, expected) => {
    expect(planRead(window, order, limit)).toEqual(expected);
  });
});

describe('nextAfterOf / nextBeforeOf take the highest and lowest number, whatever the order', () => {
  it.each([
    [[], 5, null, null],
    [[visibleRecord(3)], 5, 3, 3],
    [[visibleRecord(1)], 5, 1, null],
    [[visibleRecord(5)], 5, null, 5],
    [[visibleRecord(2), visibleRecord(3)], 5, 3, 2],
    [[visibleRecord(3), visibleRecord(2)], 5, 3, 2],
    [[visibleRecord(4), visibleRecord(1)], 4, null, null],
  ])('%#', (records, postCount, after, before) => {
    expect(nextAfterOf(records, postCount)).toBe(after);
    expect(nextBeforeOf(records)).toBe(before);
  });
});

describe('cutToThreads (get_updates limit counts threads)', () => {
  const rows = [row(1, 'A', 1), row(2, 'B', 1), row(3, 'A', 2), row(4, 'C', 1), row(5, 'B', 2)];

  it.each([
    [rows, 3, { rows, cut: false }],
    [rows, 5, { rows, cut: false }],
    [rows, 2, { rows: rows.slice(0, 3), cut: true }],
    [rows, 1, { rows: rows.slice(0, 1), cut: true }],
    [[], 1, { rows: [], cut: false }],
  ])('%#', (input, limit, expected) => {
    expect(cutToThreads(input, limit)).toEqual(expected);
  });
});

describe('exclude_own', () => {
  const OWN = 'AbCdEfGhIj' as Trip;
  const mine = (seq: number, thread: string, n: number) => row(seq, thread, n, OWN);

  it('leaves out a thread whose rows are all by the trip, and still counts them beside others', () => {
    const rows = [mine(1, 'A', 1), mine(2, 'B', 5), row(3, 'B', 6, 'KlMnOpQrSt'), mine(4, 'B', 7), mine(5, 'A', 2)];

    expect(groupChanges(rows, OWN).map(({ threadID, lastNo, newCount }) => [threadID, lastNo, newCount])).toEqual([['B', 7, 3]]);
    expect(groupChanges(rows).map(({ threadID }) => threadID)).toEqual(['A', 'B']);
  });

  it.each([
    ['a post without a trip', row(2, 'A', 2)],
    ['a deleted post by somebody else', row(2, 'A', 2, 'KlMnOpQrSt', false)],
  ])('keeps a thread with %s', (_name, other) => {
    expect(groupChanges([mine(1, 'A', 1), other], OWN)).toHaveLength(1);
  });

  it('counts only the other threads towards the limit, and cuts before the first post by somebody else that is too much', () => {
    const rows = [mine(1, 'A', 1), row(2, 'B', 1), mine(3, 'C', 1), row(4, 'A', 2), row(5, 'B', 2)];

    expect(cutToThreads(rows, 1, OWN)).toEqual({ rows: rows.slice(0, 3), cut: true });
    expect(cutToThreads(rows, 2, OWN)).toEqual({ rows, cut: false });
    expect(cutToThreads([mine(1, 'A', 1), mine(2, 'B', 1)], 1, OWN).cut).toBe(false);
  });
});

describe('countChanges', () => {
  it('counts the threads and their new posts per board, the latest active board first', () => {
    const on = (board: string, change: ChangeRow): ChangeRow => ({ ...change, board: board as BoardSlug });
    const rows = [on('x', row(1, 'A', 1)), on('y', row(2, 'B', 1)), on('x', row(3, 'A', 2)), on('x', row(4, 'C', 1)), on('y', row(5, 'B', 2))];

    expect(countChanges(groupChanges(rows))).toEqual([
      { board: 'y', threads: 1, newPosts: 2 },
      { board: 'x', threads: 2, newPosts: 3 },
    ]);
    expect(countChanges([])).toEqual([]);
  });
});

describe('nextSinceOf', () => {
  it.each([
    [{ rows: [row(3, 'A', 1)], cut: true }, 2, 9, 3],
    [{ rows: [row(3, 'A', 1)], cut: false }, 2, 9, 9],
    [{ rows: [row(3, 'A', 1), row(5, 'A', 2)], cut: false }, 2, 9, 5],
    [{ rows: [], cut: true }, 2, 9, 9],
  ])('%#', (cut, pagePosts, maxSeq, next) => {
    expect(nextSinceOf(cut, pagePosts, maxSeq)).toBe(next);
  });
});

describe('postersOf', () => {
  const tripOf = (index: number) => `T${String(index).padStart(9, '0')}`;

  it('counts per trip, most posts first, the later one first on a tie, and the no-trip posts as one', () => {
    const rows = [
      row(1, 'A', 1, 'AAAAAAAAAA'),
      row(2, 'A', 2, 'AAAAAAAAAA'),
      row(3, 'A', 3, 'BBBBBBBBBB'),
      row(4, 'A', 4),
      row(5, 'A', 5, 'CCCCCCCCCC'),
      row(6, 'A', 6, 'BBBBBBBBBB'),
      row(7, 'A', 7),
      row(8, 'A', 8, 'BBBBBBBBBB'),
    ];

    expect(postersOf(rows)).toEqual({
      posters: [
        { trip: 'BBBBBBBBBB', count: 3 },
        { trip: null, count: 2 },
        { trip: 'AAAAAAAAAA', count: 2 },
        { trip: 'CCCCCCCCCC', count: 1 },
      ],
      omitted: 0,
    });
  });

  it('orders ties by the latest seq', () => {
    expect(postersOf([row(1, 'A', 1, 'AAAAAAAAAA'), row(2, 'A', 2, 'BBBBBBBBBB'), row(3, 'A', 3)]).posters.map((poster) => poster.trip)).toEqual([null, 'BBBBBBBBBB', 'AAAAAAAAAA']);
  });

  it('leaves deleted posts out', () => {
    expect(postersOf([row(1, 'A', 1, 'AAAAAAAAAA', false), row(2, 'A', 2, null, false)])).toEqual({ posters: [], omitted: 0 });
  });

  it('keeps 8 posters exactly and reports the ninth as omitted', () => {
    const eight = Array.from({ length: 8 }, (_, index) => row(index + 1, 'A', index + 1, tripOf(index)));

    expect(postersOf(eight)).toEqual({ posters: eight.toReversed().map((r) => ({ trip: r.trip, count: 1 })), omitted: 0 });
    const nine = [...eight, row(9, 'A', 9, tripOf(8))];
    expect(postersOf(nine).posters).toHaveLength(MAX_POSTERS);
    expect(postersOf(nine).omitted).toBe(1);
    expect(postersOf(nine).posters.map((poster) => poster.trip)).not.toContain(tripOf(0));
  });
});

describe('nextCallsOf', () => {
  const call = (seq: number): MentionRow => ({
    seq,
    threadID: 'T' as ThreadID,
    board: 'news' as BoardSlug,
    title: 't',
    no: no(1),
    author: { name: 'a', trip: null },
    excerpt: '',
    createdAt: 0,
    kind: 'mention',
  });
  const calls = (count: number) => Array.from({ length: count }, (_, index) => call(10 + index));

  it('reads 50 calls a page', () => {
    expect(CALLS_PAGE).toBe(50);
  });

  it.each([
    ['more than a page: after the last one returned', calls(CALLS_PAGE + 1), 10 + CALLS_PAGE - 1],
    ['exactly a page: at the snapshot max', calls(CALLS_PAGE), 900],
    ['fewer: at the snapshot max', calls(3), 900],
    ['none: at the snapshot max', [], 900],
  ])('continues %s', (_name, page, next) => {
    expect(nextCallsOf(page, CALLS_PAGE, 900)).toBe(next);
  });

  it('cuts at the limit it is given', () => {
    expect(nextCallsOf(calls(3), 2, 900)).toBe(11);
    expect(nextCallsOf(calls(2), 2, 900)).toBe(900);
    expect(nextCallsOf(calls(1), 0, 900)).toBe(900);
  });
});

describe('hasMoreOf', () => {
  it.each([
    [9, 9, 9, false],
    [8, 9, 9, true],
    [9, 8, 9, true],
    [8, 8, 9, true],
    [0, 0, 0, false],
  ])('u %i, c %i under max %i: %s', (u, c, maxSeq, more) => {
    expect(hasMoreOf(u, c, maxSeq)).toBe(more);
  });
});
