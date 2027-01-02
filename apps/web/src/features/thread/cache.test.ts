import type { BoardSlug, Post, PostNo, Thread } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { THREAD_ID, deletedPost, thread, visiblePost } from '../../server/domain.fixture';
import type { ThreadPosts } from '../../server/services/types';
import { MAX_POST_CHARS } from '../markdown/highlight/budget';
import { MAX_PAGE_CHARS } from '../markdown/highlight/page-budget';
import {
  type ThreadPostsData,
  appendPosts,
  endOf,
  gapsOf,
  findLoadedPost,
  firstLoadedAfter,
  flattenPosts,
  highlightAllowances,
  insertPage,
  lastLoadedNo,
  latestThread,
  markThreadDeleted,
  postPlace,
  rangeWindow,
  relocateThread,
  replacePost,
  threadItems,
  threadPostsKey,
  withKnownDeletions,
} from './cache';

const post = (no: number): Post => ({ ...visiblePost, no: no as PostNo });
const page = (...nos: number[]): ThreadPosts => ({ thread, posts: nos.map(post), nextAfterNo: null, nextBeforeNo: null });
const data = (...pages: ThreadPosts[]): ThreadPostsData => ({ pages, pageParams: pages.map(() => ({ kind: 'head' })) });

describe('threadPostsKey', () => {
  it('is per thread', () => {
    expect(threadPostsKey(THREAD_ID)).toEqual(['thread', THREAD_ID, 'posts']);
  });
});

describe('flattenPosts', () => {
  it('orders the posts oldest first and drops duplicates', () => {
    expect(flattenPosts(data(page(3, 4), page(1, 2, 3))).map((p) => p.no)).toEqual([1, 2, 3, 4]);
    expect(flattenPosts(data(page(9, 8), page(1))).map((p) => p.no)).toEqual([1, 8, 9]);
  });
});

describe('findLoadedPost', () => {
  it('finds a post in any page, or nothing', () => {
    expect(findLoadedPost(data(page(1, 2), page(3)), 3)).toEqual(post(3));
    expect(findLoadedPost(data(page(1)), 9)).toBeUndefined();
    expect(findLoadedPost(undefined, 1)).toBeUndefined();
  });
});

describe('lastLoadedNo', () => {
  it('is the highest no, or 0 for nothing', () => {
    expect(lastLoadedNo(data(page(5, 6), page(1, 2)))).toBe(6);
    expect(lastLoadedNo(data(page()))).toBe(0);
    expect(lastLoadedNo(data())).toBe(0);
  });
});

describe('latestThread', () => {
  it('is the page thread with the most posts (the freshest read)', () => {
    const newer = { ...thread, postCount: 9 };
    expect(latestThread(data(page(1), { ...page(8), thread: newer }, page(2)))).toBe(newer);
    expect(latestThread(data(page(1), { ...page(2), thread: { ...thread } }))).toBe(thread);
    expect(latestThread(data())).toBeUndefined();
  });
});

describe('endOf', () => {
  it('is the thread end the page opened with, or the newest loaded post past it', () => {
    expect(endOf(data(page(1, 2)), 900)).toBe(900);
    expect(endOf(data(page(1, 2), page(901)), 900)).toBe(901);
    expect(endOf(data(page(1, 2)), 2)).toBe(2);
  });
});

const nos = (items: ReturnType<typeof threadItems>) => items.map((item) => (item.kind === 'post' ? item.post.no : `${item.from}-${item.to}`));

describe('threadItems', () => {
  it.each<[string, number[], number, (number | string)[]]>([
    ['nothing missing', [1, 2, 3], 3, [1, 2, 3]],
    ['a trailing gap up to the end', [1, 2], 9, [1, 2, '3-9']],
    ['a gap between the head and the tail', [1, 2, 8, 9], 9, [1, 2, '3-7', 8, 9]],
    ['one missing post', [1, 3], 3, [1, '2-2', 3]],
    ['several gaps', [1, 4, 7], 9, [1, '2-3', 4, '5-6', 7, '8-9']],
    ['a leading gap', [5], 5, ['1-4', 5]],
    ['an empty thread', [], 0, []],
  ])('shows %s', (_, loaded, end, shown) => {
    expect(nos(threadItems(loaded.map(post), end))).toEqual(shown);
  });
});

describe('gapsOf', () => {
  it('keeps only the gap markers', () => {
    expect(gapsOf(threadItems([post(1), post(4)], 6))).toEqual([
      { kind: 'gap', from: 2, to: 3 },
      { kind: 'gap', from: 5, to: 6 },
    ]);
  });
});

describe('withKnownDeletions', () => {
  const removed = { ...deletedPost, no: 2 as PostNo };

  it('puts a deletion already known in place of the version the read brought', () => {
    const read = page(1, 2);
    expect(withKnownDeletions(read, (no) => (no === 2 ? removed : undefined))).toEqual({ ...read, posts: [post(1), removed] });
  });

  it('keeps what the read brought when the known one is not a deletion: the read may be newer', () => {
    const read = page(1, 2);
    expect(withKnownDeletions(read, () => ({ ...post(2), createdAt: 0 }))).toEqual(read);
  });
});

describe('postPlace', () => {
  it.each<[string, number[], number, number, 'loaded' | 'gap' | 'later' | 'absent']>([
    ['a loaded post', [1, 2, 3], 5, 2, 'loaded'],
    ['a post in a gap', [1, 2, 9], 9, 5, 'gap'],
    ['a post in the trailing gap', [1, 2], 9, 9, 'gap'],
    ['>>1 not loaded', [5], 5, 1, 'gap'],
    ['past the end: a pull may still bring it', [1, 2], 9, 10, 'later'],
    ['the end itself, not loaded', [1, 2], 3, 3, 'gap'],
    ['>>0', [1, 2], 9, 0, 'absent'],
  ])('%s', (_, loaded, end, no, place) => {
    expect(postPlace(loaded.map(post), end, no)).toBe(place);
  });
});

describe('rangeWindow', () => {
  const posts = (...loaded: number[]) => loaded.map(post);

  it.each<[string, Parameters<typeof rangeWindow>[0], number[], number, ReturnType<typeof rangeWindow>]>([
    ['forward reads a page after the gap start, bounded by its end', { kind: 'forward', to: 850 }, [1, 50, 851], 900, { kind: 'after', after: 50 as PostNo, until: 850 as PostNo }],
    ['forward reads the gap that holds `to`', { kind: 'forward', to: 9 }, [1, 3, 4, 10], 10, { kind: 'after', after: 4 as PostNo, until: 9 as PostNo }],
    ['forward from a leading gap reads from >>1', { kind: 'forward', to: 4 }, [5], 5, { kind: 'head' }],
    ['backward reads the page before the gap end', { kind: 'backward', from: 51 }, [1, 50, 851], 900, { kind: 'before', before: 851 as PostNo }],
    ['backward from a trailing gap reads the tail', { kind: 'backward', from: 51 }, [1, 50], 900, { kind: 'tail' }],
    ['latest reads the tail', { kind: 'latest' }, [1, 2], 9, { kind: 'tail' }],
    ['latest reads the tail even with nothing missing', { kind: 'latest' }, [1, 2], 2, { kind: 'tail' }],
    ['forward with its gap gone reads nothing', { kind: 'forward', to: 5 }, [1, 2, 3, 4, 5], 5, undefined],
    ['backward with its gap gone reads nothing', { kind: 'backward', from: 3 }, [1, 2, 3], 3, undefined],
    ['forward for a loaded post before a gap reads nothing', { kind: 'forward', to: 1 }, [1, 2], 5, undefined],
    ['post reads from that post to its gap end', { kind: 'post', no: 775 }, [1, 50, 941, 990], 990, { kind: 'after', after: 774 as PostNo, until: 940 as PostNo }],
    ['post at its gap start reads from there', { kind: 'post', no: 51 }, [1, 50], 990, { kind: 'after', after: 50 as PostNo, until: 990 as PostNo }],
    ['post at its gap end reads that one post onward', { kind: 'post', no: 940 }, [1, 941], 990, { kind: 'after', after: 939 as PostNo, until: 940 as PostNo }],
    ['post >>1 not loaded reads from >>1', { kind: 'post', no: 1 }, [5], 5, { kind: 'head' }],
    ['post already loaded reads nothing', { kind: 'post', no: 2 }, [1, 2, 3], 5, undefined],
    ['post past the end reads nothing', { kind: 'post', no: 9 }, [1], 5, undefined],
  ])('%s', (_, request, loaded, end, window) => {
    expect(rangeWindow(request, posts(...loaded), end)).toEqual(window);
  });
});

describe('insertPage', () => {
  it('adds a range read as its own page with its window', () => {
    const result = insertPage(data(page(1, 2)), page(8, 9), { kind: 'tail' });
    expect(result.pages).toEqual([page(1, 2), page(8, 9)]);
    expect(result.pageParams).toEqual([{ kind: 'head' }, { kind: 'tail' }]);
  });
});

describe('firstLoadedAfter', () => {
  it('is the first loaded post after a no, or nothing', () => {
    expect(firstLoadedAfter([post(1), post(5), post(6)], 1)).toBe(5);
    expect(firstLoadedAfter([post(1), post(5), post(6)], 5)).toBe(6);
    expect(firstLoadedAfter([post(1)], 1)).toBeUndefined();
  });
});

describe('appendPosts', () => {
  it('adds newer posts to the page that holds the newest post and refreshes the thread on every page', () => {
    const newer = { ...thread, postCount: 5 };
    const tail: ThreadPosts = { ...page(2, 3), nextAfterNo: 3 as PostNo, nextBeforeNo: 2 as PostNo };
    const result = appendPosts(data(page(1), tail), { thread: newer, posts: [post(3), post(4), post(5)], nextAfterNo: 5 as PostNo, nextBeforeNo: 3 as PostNo });
    expect(result.pages).toEqual([
      { ...page(1), thread: newer },
      { thread: newer, posts: [post(2), post(3), post(4), post(5)], nextAfterNo: 5, nextBeforeNo: 2 },
    ]);
    expect(result.pageParams).toEqual([{ kind: 'head' }, { kind: 'head' }]);
  });

  it('keeps the thread fresh even when nothing new came', () => {
    const newer = { ...thread, postCount: 3 };
    expect(appendPosts(data(page(3)), { ...page(3), thread: newer }).pages).toEqual([{ ...page(3), thread: newer }]);
  });

  it('adds the posts to the page holding the newest post, wherever it is', () => {
    const result = appendPosts(data(page(1, 2), page(8, 9), page(3, 4)), page(10));
    expect(result.pages.map((p) => p.posts.map((x) => x.no))).toEqual([
      [1, 2],
      [8, 9, 10],
      [3, 4],
    ]);
  });

  it('adds the posts to the last page when none is loaded yet', () => {
    expect(appendPosts(data(page(), page()), page(1)).pages.map((p) => p.posts.map((x) => x.no))).toEqual([[], [1]]);
  });

  it('leaves an empty cache alone', () => {
    const empty = data();
    expect(appendPosts(empty, page(1))).toBe(empty);
  });
});

describe('markThreadDeleted', () => {
  const stated = (state: Thread['state'], ...nos: number[]): ThreadPosts => ({ thread: { ...thread, state }, posts: nos.map(post), nextAfterNo: null, nextBeforeNo: null });

  it('marks every page deleted, so the freshest metadata shows the notice wherever it is', () => {
    const marked = markThreadDeleted(data(stated({ kind: 'open' }, 1), stated({ kind: 'full' }, 9), stated({ kind: 'open' }, 5)), 9);

    expect(marked.pages.map((p) => p.thread.state)).toEqual([
      { kind: 'deleted', deletedAt: 9 },
      { kind: 'deleted', deletedAt: 9 },
      { kind: 'deleted', deletedAt: 9 },
    ]);
    expect(latestThread(marked)?.state).toEqual({ kind: 'deleted', deletedAt: 9 });
  });

  it('marks the pages still open when one is already deleted', () => {
    const marked = markThreadDeleted(data(stated({ kind: 'deleted', deletedAt: 3 }, 1), stated({ kind: 'open' }, 2)), 9);
    expect(marked.pages.map((p) => p.thread.state.kind)).toEqual(['deleted', 'deleted']);
  });

  it('keeps a thread that is already deleted as it is', () => {
    const before = data(stated({ kind: 'deleted', deletedAt: 3 }));

    expect(markThreadDeleted(before, 9)).toBe(before);
  });

  it('leaves an empty cache alone', () => {
    const empty = data();

    expect(markThreadDeleted(empty, 9)).toBe(empty);
  });
});

describe('replacePost', () => {
  it('swaps the post with the same no wherever it is', () => {
    const deleted = { ...deletedPost, no: 2 as PostNo };
    expect(replacePost(data(page(3), page(1, 2)), deleted).pages).toEqual([page(3), { ...page(1), posts: [post(1), deleted] }]);
  });
});

describe('highlightAllowances', () => {
  const CODE = `\`\`\`ts\n${'x'.repeat(MAX_POST_CHARS)}\n\`\`\``;
  const withBody = (no: number, body: Extract<Post['state'], { kind: 'visible' }>['body']): Post => ({ ...visiblePost, no: no as PostNo, state: { ...visiblePost.state, body } as Post['state'] });
  const full = (no: number): Post => withBody(no, { kind: 'full', markdown: CODE, chars: CODE.length, textChars: CODE.length });
  const truncated = (no: number): Post => withBody(no, { kind: 'truncated', excerpt: CODE, chars: 30_000, textChars: 30_000 });
  const deleted = (no: number): Post => ({ ...deletedPost, no: no as PostNo });
  const pageOf = (...posts: Post[]): ThreadPosts => ({ thread, posts, nextAfterNo: null, nextBeforeNo: null });

  it('folds a budget over each page in order, counting full bodies and excerpts, not deleted posts', () => {
    expect(MAX_PAGE_CHARS / MAX_POST_CHARS).toBe(3);
    const allowances = highlightAllowances(data(pageOf(full(1), deleted(2), truncated(3), full(4), full(5))));
    expect([...allowances]).toEqual([
      [1, MAX_POST_CHARS],
      [2, MAX_POST_CHARS],
      [3, MAX_POST_CHARS],
      [4, MAX_POST_CHARS],
      [5, 0],
    ]);
  });

  it('folds from the oldest post of a page, so a page read newest first spends the budget the same way', () => {
    const allowances = highlightAllowances(data(pageOf(full(5), full(4), full(3), full(2), full(1))));
    expect([5, 4, 3, 2, 1].map((no) => allowances.get(no as PostNo))).toEqual([0, 0, MAX_POST_CHARS, MAX_POST_CHARS, MAX_POST_CHARS]);
  });

  it('keeps what loaded posts may highlight when newer posts arrive below', () => {
    const before = highlightAllowances(data(pageOf(full(1), full(2))));
    const after = highlightAllowances(appendPosts(data(pageOf(full(1), full(2))), pageOf(full(3), full(4))));
    expect([after.get(1 as PostNo), after.get(2 as PostNo)]).toEqual([before.get(1 as PostNo), before.get(2 as PostNo)]);
    expect(after.get(4 as PostNo)).toBe(0);
  });

  it('gives each page its own budget', () => {
    const allowances = highlightAllowances(data(pageOf(full(1), full(2), full(3)), pageOf(full(4))));
    expect(allowances.get(4 as PostNo)).toBe(MAX_POST_CHARS);
    expect(allowances.get(3 as PostNo)).toBe(MAX_POST_CHARS);
  });
});

describe('relocateThread', () => {
  const on = (board: string, ...nos: number[]): ThreadPosts => ({ ...page(...nos), thread: { ...thread, board: board as BoardSlug } });

  it('puts every page on the new board, so whichever metadata is read says so', () => {
    const moved = relocateThread(data(on('news', 1), on('tech', 9)), 'tech' as BoardSlug);

    expect(moved.pages.map((p) => p.thread.board)).toEqual(['tech', 'tech']);
    expect(moved.pages.map((p) => p.posts.map((one) => one.no))).toEqual([[1], [9]]);
    expect(moved.pageParams).toEqual([{ kind: 'head' }, { kind: 'head' }]);
  });

  it('keeps the same reference when every page is already there', () => {
    const before = data(on('tech', 1), on('tech', 2));

    expect(relocateThread(before, 'tech' as BoardSlug)).toBe(before);
  });
});
