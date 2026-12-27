import { describe, expect, it } from 'vitest';
import {
  answerLine,
  estimateTokens,
  isProfileName,
  isRight,
  markdownTable,
  mean,
  nearIdentical,
  percent,
  postsShown,
  PROFILES,
  rankOf,
  recallAt,
  samePost,
  skeletonOf,
  withProfile,
} from './context-eval';

describe('profiles', () => {
  it('adds nothing to a call by default', () => {
    expect(withProfile(PROFILES.defaults, 'search', { query: 'a' })).toEqual({ query: 'a' });
  });

  it('fills in what a call leaves out, and only that', () => {
    expect(withProfile(PROFILES['small-pages'], 'search', { query: 'a' })).toEqual({ query: 'a', limit: 10 });
    expect(withProfile(PROFILES['small-pages'], 'read_thread', { limit: 5 })).toEqual({ limit: 5, max_chars: 4000 });
    expect(withProfile(PROFILES['small-pages'], 'post', { body: 'a' })).toEqual({ body: 'a' });
  });

  it('knows its names', () => {
    expect(['defaults', 'small-pages', 'toString', ''].map(isProfileName)).toEqual([true, true, false, false]);
  });
});

it('estimates a token per Japanese character and per four of ASCII', () => {
  expect(estimateTokens('')).toBe(0);
  expect(estimateTokens('猫の話')).toBe(3);
  expect(estimateTokens('abcde')).toBe(2);
  expect(estimateTokens('猫 cat\u007f\u0080')).toBe(4);
  expect(estimateTokens('😀')).toBe(1);
});

describe('near-identical posts', () => {
  it('leaves the letters of an excerpt', () => {
    expect(skeletonOf('結果 #12: 応答は 120 ミリ秒、run-3f_a9 は 2026-12-01T09:00 に\n済んだ。')).toBe('結果応答はミリ秒はに済んだ');
    expect(skeletonOf('plain words, が')).toBe('plainwordsが');
  });

  it('counts each one after the first of its kind', () => {
    expect(nearIdentical(['異常なし 1 件', '異常なし 2 件', '異常なし 30 件。', '異常あり 1 件', '別の話', '別の話!'])).toBe(3);
    expect(nearIdentical(['a', 'b'])).toBe(0);
  });

  it('does not take posts without letters for the same', () => {
    expect(nearIdentical(['1', '2', '...'])).toBe(0);
  });
});

const post = (thread_id: string, no: number) => ({ thread_id, no });

describe('ranks', () => {
  const hits = [post('a', 1), post('b', 1), post('a', 2)];

  it('is the place of the first wanted post', () => {
    expect(rankOf(hits, [post('a', 1)])).toBe(1);
    expect(rankOf(hits, [post('a', 2), post('b', 1)])).toBe(2);
    expect(rankOf(hits, [post('b', 2)])).toBeUndefined();
    expect(samePost(post('a', 1), post('b', 1))).toBe(false);
  });

  it('counts the questions answered down to a depth', () => {
    expect(recallAt([1, 5, 6, undefined], 5)).toBe(0.5);
    expect(recallAt([1, 5, 6, undefined], 10)).toBe(0.75);
  });

  it('averages', () => {
    expect(mean([1, 2, 6])).toBe(3);
  });
});

describe('postsShown', () => {
  it('finds the hits of a search and the posts around them', () => {
    expect(postsShown({ hits: [{ thread_id: 'a', no: 3, excerpt: 'x', answered_by: [post('b', 9)], context: [{ no: 2, excerpt: 'y' }] }] })).toEqual([post('a', 3), post('a', 2)]);
  });

  it('takes the thread of a page for its posts', () => {
    expect(
      postsShown({
        thread: { id: 'a' },
        posts: [
          { no: 1, body: 'x' },
          { no: 2, deleted: true },
          { no: 3, excerpt: '' },
        ],
      }),
    ).toEqual([post('a', 1), post('a', 3)]);
  });

  it('reads a whole post', () => {
    expect(postsShown({ thread_id: 'a', no: 1, text: 'x', next_offset: null })).toEqual([post('a', 1)]);
  });

  it.each([
    null,
    'a',
    3,
    [],
    {},
    { no: 1, body: 'no thread' },
    { thread: 'a', no: 1, body: 'x' },
    { thread: { id: 1 }, no: 1, body: 'x' },
    { thread_id: 'a', no: '1', body: 'x' },
    { thread_id: 'a', no: 1, body: 1 },
  ])('finds none in %j', (answer) => {
    expect(postsShown(answer)).toEqual([]);
  });
});

describe('the answer of an agent', () => {
  it('is its last answer line', () => {
    expect(answerLine('調べました。\n答え: 1\n**答え:** 15 時 \n以上')).toBe('15 時');
    expect(answerLine('答え：35')).toBe('35');
    expect(answerLine('- 答え : 35')).toBe('35');
    expect(answerLine('この答え: は違う')).toBeUndefined();
    expect(answerLine('')).toBeUndefined();
  });

  it('is right with one text of every group', () => {
    const expected = { right: [['Postgres', 'PostgreSQL'], ['同時']] };
    expect(isRight('答え: Postgres。同時に書くと失敗したため', expected)).toBe(true);
    expect(isRight('答え: Postgres', expected)).toBe(false);
    expect(isRight('Postgres、同時', expected)).toBe(false);
  });

  it('is wrong with a text that must not be there', () => {
    expect(isRight('答え: 15 時', { right: [['15']], wrong: ['17'] })).toBe(true);
    expect(isRight('答え: 15 時か 17 時', { right: [['15']], wrong: ['12', '17'] })).toBe(false);
  });

  it('takes a number only as a whole, in either width', () => {
    expect(isRight('答え: 48', { right: [['8']] })).toBe(false);
    expect(isRight('答え: 150', { right: [['15']] })).toBe(false);
    expect(isRight('答え: 80', { right: [['8']] })).toBe(false);
    expect(isRight('答え: ８時間', { right: [['8']] })).toBe(true);
    expect(isRight('答え: #33a', { right: [['3a']] })).toBe(true);
    expect(isRight('答え: 1a8', { right: [['a8']] })).toBe(true);
  });
});

it('prints shares and tables', () => {
  expect(percent(0.625)).toBe('63%');
  expect(
    markdownTable(
      ['a', 'b'],
      [
        ['x', 1],
        ['y', 2],
      ],
    ),
  ).toBe('| a | b |\n| --- | --- |\n| x | 1 |\n| y | 2 |');
});
