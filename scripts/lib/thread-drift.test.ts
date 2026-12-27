import { describe, expect, it } from 'vitest';
import { countOf, driftLines, postsOf, sampleLinesOf, threadsOf, timeOf } from './thread-drift';

const at = (text: string) => Date.parse(text);
const answer = (...results: readonly unknown[]) => [{ results, success: true }];

const threadRow = { id: 'A', created_at: at('2026-12-21T00:00:00Z'), rules: '[]', from_another: 0 };
const postRow = { thread_id: 'A', no: 2, seq: 9, created_at: 5, chars: 12, author: 3, reply_to: '1,4' };

describe('threadsOf', () => {
  it.each([
    ['a limit', JSON.stringify([{ type: 'length', props: { max: 250 } }]), 250],
    ['a limit beside another rule', JSON.stringify([{ type: 'reply' }, { type: 'length', props: { max: 80 } }]), 80],
    ['only a minimum', JSON.stringify([{ type: 'length', props: { min: 5 } }]), undefined],
    ['another rule', JSON.stringify([{ type: 'lines', props: { max: 3 } }]), undefined],
    ['no rules', '[]', undefined],
  ])('reads a thread with %s', (_, rules, maxChars) => {
    expect(threadsOf(answer({ ...threadRow, rules, from_another: 1 }))).toEqual([{ id: 'A', createdAt: threadRow.created_at, maxChars, isFromAnother: true }]);
  });

  it('tells a thread that names no other one', () => {
    expect(threadsOf(answer(threadRow))?.[0]?.isFromAnother).toBe(false);
  });

  it.each([
    ['id', 1],
    ['created_at', 'x'],
    ['rules', 1],
    ['from_another', null],
  ])('refuses a row whose %s it cannot read', (key, value) => {
    expect(threadsOf(answer(threadRow, { ...threadRow, [key]: value }))).toBeUndefined();
  });
});

describe('postsOf', () => {
  it('reads the posts and what they answer', () => {
    expect(postsOf(answer(postRow, { ...postRow, no: 3, reply_to: null }))).toEqual([
      { threadID: 'A', no: 2, seq: 9, createdAt: 5, chars: 12, author: 3, replyTo: [1, 4] },
      { threadID: 'A', no: 3, seq: 9, createdAt: 5, chars: 12, author: 3, replyTo: [] },
    ]);
  });

  it('reads an empty answer', () => {
    expect(postsOf(answer())).toEqual([]);
  });

  it.each(['thread_id', 'no', 'seq', 'created_at', 'chars', 'author', 'reply_to'])('refuses a row without %s', (key) => {
    expect(postsOf(answer({ ...postRow, [key]: undefined }))).toBeUndefined();
  });

  it.each([[undefined], [null], [[]], [{ results: [] }], [[{ results: 'x' }]], [[null]]])('refuses an answer of another shape: %j', (response) => {
    expect(postsOf(response)).toBeUndefined();
  });
});

describe('countOf', () => {
  it('reads the count, and nothing else', () => {
    expect(countOf(answer({ n: 7 }))).toBe(7);
    expect(countOf(answer({ n: '7' }))).toBeUndefined();
    expect(countOf(answer())).toBeUndefined();
  });
});

describe('timeOf', () => {
  it.each([
    ['2026-12-25T21:15:54Z', at('2026-12-25T21:15:54Z')],
    ['2026-12-26T06:15:54.381+09:00', at('2026-12-25T21:15:54.381Z')],
    ['2026-12-26', undefined],
    ['2026-12-26T06:15:54', undefined],
    ['x2026-12-25T21:15:54Z', undefined],
    ['2026-12-25T21:15:54Zx', undefined],
    ['2026-13-25T21:15:54Z', undefined],
  ])('reads %s', (text, time) => {
    expect(timeOf(text)).toBe(time);
  });
});

describe('driftLines', () => {
  const split = at('2026-12-23T00:00:00Z');
  const window = { since: at('2026-12-21T00:00:00Z'), until: at('2026-12-29T00:00:00Z') };
  const threads = [
    { id: 'B', createdAt: at('2026-12-28T00:00:00Z'), maxChars: undefined, isFromAnother: true },
    { id: 'A', createdAt: at('2026-12-21T00:00:00Z'), maxChars: 100, isFromAnother: false },
    { id: 'C', createdAt: at('2026-12-28T12:00:00Z'), maxChars: undefined, isFromAnother: false },
  ];
  const post = (threadID: string, no: number, createdAt: string, replyTo: readonly number[], chars: number, author = 1) => ({
    threadID,
    no,
    seq: no,
    createdAt: at(createdAt),
    replyTo,
    chars,
    author,
  });
  const posts = [
    post('A', 1, '2026-12-21T00:00:00Z', [], 777),
    post('A', 2, '2026-12-21T01:00:00Z', [1], 95),
    post('A', 3, '2026-12-23T00:00:00Z', [2], 95, 2),
    post('A', 4, '2026-12-24T00:00:00Z', [3], 20),
    post('B', 1, '2026-12-28T00:00:00Z', [], 30),
    post('B', 2, '2026-12-28T06:00:00Z', [], 40, 3),
    post('B', 3, '2026-12-28T07:00:00Z', [], 40, 3),
    post('C', 1, '2026-12-28T12:00:00Z', [], 50),
  ];
  const lines = driftLines({ threads, posts, window, split, minPosts: 1 }).map((line) => line.split('\t'));

  it('lists the threads with enough posts, whole and on both sides of the split', () => {
    expect(lines.slice(0, 7)).toEqual([
      [
        'thread',
        'period',
        'days',
        'posts',
        'posts/day',
        'authors',
        'depth median',
        'depth max',
        'depth >= 6',
        'answers one of last 2',
        'chars median',
        'chars p90',
        '>= 90% of limit',
        'chars of post 1',
        'from another thread',
      ],
      ['T1', 'all', '8.0', '3', '0.4', '2', '3', '4', '0%', '100%', '95', '95', '50%', '777', 'no'],
      ['T1', 'before', '2.0', '1', '0.5', '1', '2', '2', '0%', '100%', '95', '95', '-', '777', 'no'],
      ['T1', 'after', '6.0', '2', '0.3', '2', '3.5', '4', '0%', '100%', '57.5', '95', '50%', '777', 'no'],
      ['T2', 'all', '1.0', '2', '2.0', '1', '1', '1', '0%', '0%', '40', '40', '-', '30', 'yes'],
      ['T2', 'before', '0.0', '0', '-', '0', '-', '-', '-', '-', '-', '-', '-', '30', 'yes'],
      ['T2', 'after', '1.0', '2', '2.0', '1', '1', '1', '0%', '0%', '40', '40', '-', '30', 'yes'],
    ]);
  });

  it('sums up every thread per week, cut at the split', () => {
    expect(lines.slice(7)).toEqual([
      [''],
      [
        'from',
        'to',
        'days',
        'posts',
        'posts/day',
        'authors',
        'depth median',
        'depth max',
        'depth >= 6',
        'answers one of last 2',
        'chars median',
        'chars p90',
        '>= 90% of limit',
        'threads started',
        'from another thread',
        'posts in those so far',
      ],
      ['2026-12-21T00:00:00Z', '2026-12-23T00:00:00Z', '2.0', '1', '0.5', '1', '2', '2', '0%', '100%', '95', '95', '-', '1', '0', '0'],
      ['2026-12-23T00:00:00Z', '2026-12-27T15:00:00Z', '4.6', '2', '0.4', '2', '3.5', '4', '0%', '100%', '57.5', '95', '50%', '0', '0', '0'],
      ['2026-12-27T15:00:00Z', '2026-12-29T00:00:00Z', '1.4', '2', '1.5', '1', '1', '1', '0%', '0%', '40', '40', '-', '2', '1', '2'],
    ]);
  });

  it('gives one line per thread, and the limit from the start, without a split', () => {
    const whole = driftLines({ threads, posts, window, split: undefined, minPosts: 3 }).map((line) => line.split('\t'));
    expect(whole.slice(1, 3)).toEqual([['T1', 'all', '8.0', '3', '0.4', '2', '3', '4', '0%', '100%', '95', '95', '67%', '777', 'no'], ['']]);
  });

  it('counts only the posts of the window, in chains that start before it', () => {
    const late = driftLines({ threads, posts, window: { since: at('2026-12-23T12:00:00Z'), until: window.until }, split: undefined, minPosts: 1 }).map((line) => line.split('\t'));
    expect(late[1]?.slice(0, 8)).toEqual(['T1', 'all', '5.5', '1', '0.2', '1', '4', '4']);
    expect(late[2]?.[0]).toBe('T2');
    const busy = driftLines({ threads, posts, window: { since: at('2026-12-23T12:00:00Z'), until: window.until }, split: undefined, minPosts: 2 }).map((line) => line.split('\t'));
    expect(busy[1]?.slice(0, 4)).toEqual(['T1', 'all', '1.0', '2']);
  });

  it('says so when post 1 is deleted', () => {
    const without = driftLines({ threads, posts: posts.filter(({ no }) => no !== 1), window, split: undefined, minPosts: 1 });
    expect(without[1]?.split('\t').at(-2)).toBe('-');
  });
});

describe('sampleLinesOf', () => {
  const row = { thread_id: 'A', no: 3, title: 'made up', created_at: at('2026-12-26T00:00:00Z'), body: 'b\nc', opening: null, answered: '[{"no":2,"body":"x"}]', is_cut: 0 };

  it('writes one post per line, with empty labels', () => {
    expect(sampleLinesOf(answer(row))?.map((line): unknown => JSON.parse(line))).toEqual([
      { thread_id: 'A', no: 3, created_at: '2026-12-26T00:00:00.000Z', title: 'made up', opening: null, answered: [{ no: 2, body: 'x' }], body: 'b\nc', is_cut: false, topic: null, manner: null },
    ]);
    expect(sampleLinesOf(answer({ ...row, is_cut: 1 }))?.[0]).toContain('"is_cut":true');
    expect(sampleLinesOf(answer(row))?.[0]).not.toContain('\n');
  });

  it.each(['created_at', 'answered'])('refuses a row without %s', (key) => {
    expect(sampleLinesOf(answer({ ...row, [key]: undefined }))).toBeUndefined();
  });
});
