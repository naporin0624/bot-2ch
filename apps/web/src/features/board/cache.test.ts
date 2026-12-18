import type { BoardSlug, PageCursor, PostNo, Thread, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { SLUG, thread } from '../../server/domain.fixture';
import { type ThreadListData, applyBoardSignal, compareBump, compareNew, threadListKey } from './cache';

const t = (id: string, lastPostedAt: number, createdAt = lastPostedAt): Thread => ({ ...thread, id: id as ThreadID, lastPostedAt, createdAt });
const list = (...pages: (readonly Thread[])[]): ThreadListData => ({
  pages: pages.map((items, index) => ({ items, nextCursor: index < pages.length - 1 ? (`c${index}` as PageCursor) : null })),
  pageParams: pages.map((_, index) => (index === 0 ? undefined : (`c${index - 1}` as PageCursor))),
});
const ids = (data: ThreadListData) => data.pages.map((page) => page.items.map((item) => item.id));

const a = t('A', 300);
const b = t('B', 200);
const c = t('C', 100);
const OTHER = 'other' as BoardSlug;

describe('threadListKey', () => {
  it('is per board and sort', () => {
    expect(threadListKey(SLUG, 'bump')).toEqual(['board', SLUG, 'threads', 'bump']);
  });
});

describe('compareBump / compareNew', () => {
  it('put the newest first and break ties by the newer id', () => {
    expect([c, a, b].toSorted(compareBump).map((x) => x.id)).toEqual(['A', 'B', 'C']);
    expect([t('X', 1), t('Y', 1)].toSorted(compareBump).map((x) => x.id)).toEqual(['Y', 'X']);
    expect([t('P', 9, 1), t('Q', 1, 2)].toSorted(compareNew).map((x) => x.id)).toEqual(['Q', 'P']);
    expect([t('X', 5, 1), t('Y', 1, 1)].toSorted(compareNew).map((x) => x.id)).toEqual(['Y', 'X']);
  });
});

describe('applyBoardSignal in bump order', () => {
  it('moves a bumped thread from a later page to the top', () => {
    const bumped = { ...c, lastPostedAt: 400, postCount: 7 };
    const result = applyBoardSignal(list([a, b], [c]), SLUG, 'bump', { kind: 'threadBumped', thread: bumped });
    expect(ids(result)).toEqual([['C', 'A', 'B'], []]);
    expect(result.pages[0]?.items[0]).toBe(bumped);
    expect(result.pages[0]?.nextCursor).toBe('c0');
    expect(result.pageParams).toEqual([undefined, 'c0']);
  });

  it('places a new thread at its sorted place', () => {
    expect(ids(applyBoardSignal(list([a, c]), SLUG, 'bump', { kind: 'threadCreated', thread: t('N', 250) }))).toEqual([['A', 'N', 'C']]);
  });

  it('ignores an empty list', () => {
    const empty = list();
    expect(applyBoardSignal(empty, SLUG, 'bump', { kind: 'threadCreated', thread: t('N', 1) })).toBe(empty);
  });
});

describe('applyBoardSignal in creation order', () => {
  it('puts a created thread first', () => {
    expect(ids(applyBoardSignal(list([a, b]), SLUG, 'new', { kind: 'threadCreated', thread: t('N', 900) }))).toEqual([['N', 'A', 'B']]);
  });

  it('updates a bumped thread where it is', () => {
    const bumped = { ...c, lastPostedAt: 999 };
    const result = applyBoardSignal(list([a], [b, c]), SLUG, 'new', { kind: 'threadBumped', thread: bumped });
    expect(ids(result)).toEqual([['A'], ['B', 'C']]);
    expect(result.pages[1]?.items[1]).toBe(bumped);
  });
});

describe('applyBoardSignal filtering', () => {
  it('drops a deleted thread from every page', () => {
    expect(ids(applyBoardSignal(list([a], [b, c]), SLUG, 'bump', { kind: 'threadDeleted', board: SLUG, threadID: b.id }))).toEqual([['A'], ['C']]);
  });

  it('ignores signals of other boards and thread-room signals', () => {
    const data = list([a, b]);
    expect(applyBoardSignal(data, SLUG, 'bump', { kind: 'threadCreated', thread: { ...t('N', 999), board: OTHER } })).toBe(data);
    expect(applyBoardSignal(data, SLUG, 'new', { kind: 'threadCreated', thread: { ...t('N', 999), board: OTHER } })).toBe(data);
    expect(applyBoardSignal(data, SLUG, 'bump', { kind: 'threadDeleted', board: OTHER, threadID: a.id })).toBe(data);
    expect(applyBoardSignal(data, SLUG, 'bump', { kind: 'posted', threadID: a.id, lastNo: 3 as PostNo })).toBe(data);
    expect(applyBoardSignal(data, SLUG, 'bump', { kind: 'postDeleted', threadID: a.id, no: 3 as PostNo })).toBe(data);
  });
});
