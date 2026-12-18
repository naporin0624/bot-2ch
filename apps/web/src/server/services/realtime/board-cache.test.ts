import type { Page, PageCursor, Thread, ThreadID, ThreadSort } from '@bot-2ch/domain/model';
import type { InfiniteData } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { thread } from '../../domain.fixture';
import { applyBoardFrame, applyBoardFrameToList, compareThreads } from './board-cache';
import type { BoardFrame } from './wire';

const id = (n: number) => `01JFZ8Y3X5K7M9N0P1Q2R3S4T${String.fromCharCode(64 + n)}` as ThreadID;
/** Thread n: created at n, last posted at `bumped`, postCount `count`. */
const row = (n: number, bumped: number, count = 1): Thread => ({ ...thread, id: id(n), createdAt: n, lastPostedAt: bumped, postCount: count });
const page = (items: readonly Thread[], nextCursor: string | null = null): Page<Thread> => ({ items, nextCursor: nextCursor as PageCursor | null });
const frame = (upserted: readonly Thread[], deleted: readonly ThreadID[] = []): BoardFrame => ({ type: 'threads', upserted, deleted });

describe('compareThreads', () => {
  it.each<{ sort: ThreadSort; a: Thread; b: Thread; sign: number }>([
    { sort: 'bump', a: row(1, 20), b: row(2, 10), sign: -1 },
    { sort: 'bump', a: row(1, 10), b: row(2, 20), sign: 1 },
    { sort: 'bump', a: row(1, 10), b: row(2, 10), sign: 1 },
    { sort: 'bump', a: row(2, 10), b: row(1, 10), sign: -1 },
    { sort: 'new', a: row(2, 1), b: row(1, 99), sign: -1 },
    { sort: 'new', a: row(1, 99), b: row(2, 1), sign: 1 },
    { sort: 'bump', a: row(1, 10), b: row(1, 10), sign: 0 },
    { sort: 'new', a: { ...row(1, 1), createdAt: 5 }, b: { ...row(2, 1), createdAt: 3 }, sign: -1 },
  ])('$sort: sign $sign', ({ sort, a, b, sign }) => {
    expect(Math.sign(compareThreads(sort)(a, b))).toBe(sign);
  });
});

describe('applyBoardFrame (board room metadata goes straight into the cached list)', () => {
  it('leaves an unloaded list alone', () => {
    expect(applyBoardFrame(undefined, frame([row(1, 1)]), 'bump')).toBeUndefined();
  });

  it('replaces a bumped row and moves it up (bump order)', () => {
    expect(applyBoardFrame(page([row(1, 30), row(2, 20)]), frame([row(2, 40, 2)]), 'bump')).toEqual(page([row(2, 40, 2), row(1, 30)]));
  });

  it('keeps the order by creation for the new sort', () => {
    expect(applyBoardFrame(page([row(2, 20), row(1, 30)]), frame([row(1, 40, 2)]), 'new')).toEqual(page([row(2, 20), row(1, 40, 2)]));
  });

  it('keeps the larger postCount when an older change arrives late', () => {
    expect(applyBoardFrame(page([row(1, 40, 3)]), frame([row(1, 20, 2)]), 'bump')).toEqual(page([row(1, 40, 3)]));
  });

  it('takes a row with the same postCount (its state may have changed)', () => {
    const archived: Thread = { ...row(1, 40, 3), state: { kind: 'archived' } };
    expect(applyBoardFrame(page([row(1, 40, 3)]), frame([archived]), 'bump')).toEqual(page([archived]));
  });

  it('removes deleted threads', () => {
    expect(applyBoardFrame(page([row(1, 30), row(2, 20)]), frame([], [id(1)]), 'bump')).toEqual(page([row(2, 20)]));
  });

  it('adds a new thread to a complete list, wherever it sorts', () => {
    expect(applyBoardFrame(page([row(1, 30)]), frame([row(3, 50), row(4, 10)]), 'bump')).toEqual(page([row(3, 50), row(1, 30), row(4, 10)]));
  });

  it('adds an unknown thread to a cut page only when it sorts before the last row', () => {
    const cut = page([row(1, 30), row(2, 20), row(5, 15)], 'next');
    expect(applyBoardFrame(cut, frame([row(3, 18), row(4, 10)]), 'bump')).toEqual(page([row(1, 30), row(2, 20), row(3, 18), row(5, 15)], 'next'));
  });

  it('adds an unknown thread to an empty cut page', () => {
    expect(applyBoardFrame(page([], 'next'), frame([row(3, 25)]), 'bump')).toEqual(page([row(3, 25)], 'next'));
  });
});

describe('applyBoardFrameToList (the infinite list: the frame lands in the first page)', () => {
  const list = (...pages: readonly Page<Thread>[]): InfiniteData<Page<Thread>> => ({ pages: [...pages], pageParams: pages.map((_, i) => i) });

  it('leaves an unloaded list alone', () => {
    expect(applyBoardFrameToList(undefined, frame([row(1, 1)]), 'bump')).toBeUndefined();
  });

  it('moves a bumped row from a later page into the first page', () => {
    const before = list(page([row(1, 30)], 'c'), page([row(2, 20)]));
    expect(applyBoardFrameToList(before, frame([row(2, 40, 2)]), 'bump')).toEqual(list(page([row(2, 40, 2), row(1, 30)], 'c'), page([])));
  });

  it('drops a deleted row from every page', () => {
    const before = list(page([row(1, 30)], 'c'), page([row(2, 20), row(3, 10)]));
    expect(applyBoardFrameToList(before, frame([], [id(1), id(3)]), 'bump')).toEqual(list(page([], 'c'), page([row(2, 20)])));
  });

  it('keeps a later page as is when the upsert does not land in the first page', () => {
    const before = list(page([row(1, 30)], 'c'), page([row(2, 20)]));
    expect(applyBoardFrameToList(before, frame([row(2, 21, 2)]), 'bump')).toEqual(list(page([row(1, 30)], 'c'), page([row(2, 20)])));
  });

  it('keeps an empty list empty', () => {
    expect(applyBoardFrameToList(list(), frame([row(1, 1)]), 'bump')).toEqual(list());
  });
});
