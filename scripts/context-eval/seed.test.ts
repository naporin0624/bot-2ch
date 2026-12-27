import { describe, expect, it } from 'vitest';
import { EVAL_POSTS, EVAL_QUERIES as MODEL_QUERIES } from '../lib/semantic-eval';
import { EVAL_QUERIES } from './queries';
import { AUTHORS, SEED_NOW, SEED_THREADS, timeline } from './seed';
import { AGENT_TASKS } from './tasks';

const POSTS = SEED_THREADS.flatMap(({ key: thread, posts }) => posts.map((post, index) => ({ ...post, thread, no: index + 1 })));
const KEYS = POSTS.flatMap(({ key }) => (key === undefined ? [] : [key]));
const byKey = new Map(POSTS.map((post) => [post.key, post]));

describe('the seeded board', () => {
  it('names every thread and every wanted post once', () => {
    expect(new Set(SEED_THREADS.map(({ key }) => key)).size).toBe(SEED_THREADS.length);
    expect(new Set(KEYS).size).toBe(KEYS.length);
    expect([...EVAL_QUERIES.flatMap(({ wanted }) => wanted), ...AGENT_TASKS.flatMap(({ posts }) => posts)].filter((key) => !KEYS.includes(key))).toEqual([]);
  });

  it('is written in the order of its threads, before its clock', () => {
    const written = timeline();
    expect(written.every(({ at }) => at < SEED_NOW)).toBe(true);
    for (const { key, posts } of SEED_THREADS) expect(written.filter(({ thread }) => thread.key === key).map(({ no }) => no)).toEqual(posts.map((_, index) => index + 1));
  });

  it('corrects only earlier posts of the same author', () => {
    const corrections = POSTS.flatMap(({ thread, no, by, corrects = [] }) => corrects.map((target) => ({ no, by, target: POSTS.find((post) => post.thread === thread && post.no === target) })));
    expect(corrections).toHaveLength(4);
    expect(corrections.filter(({ no, by, target }) => target?.by !== by || target.no >= no)).toEqual([]);
  });

  it('answers a question that stands before it, and leaves three of the cache thread open', () => {
    const answered = POSTS.flatMap(({ answers = [] }) => answers);
    expect(answered.filter((key) => byKey.get(key)?.question !== true)).toEqual([]);
    expect(POSTS.filter(({ thread, question, key = '' }) => thread === 'cache' && question === true && !answered.includes(key)).map(({ key }) => key)).toEqual([
      'cache-open-delete',
      'cache-open-move',
      'cache-open-measure',
    ]);
  });

  it('calls only authors that have posted before', () => {
    const written = timeline();
    for (const [index, { post }] of written.entries()) {
      const called = [...post.body.matchAll(/\{trip:(\w+)\}/g)].map(([, author]) => author);
      const known = written.slice(0, index).map((earlier) => earlier.post.by as string);
      expect(called.filter((author = '') => !(author in AUTHORS) || !known.includes(author))).toEqual([]);
    }
  });

  it('holds the posts and the queries the model alone is checked with', () => {
    expect(Object.entries(EVAL_POSTS).map(([key, body]) => [key, byKey.get(key)?.body === body])).toEqual(Object.keys(EVAL_POSTS).map((key) => [key, true]));
    expect(EVAL_QUERIES).toEqual(expect.arrayContaining(MODEL_QUERIES.map(({ query, wanted }) => ({ group: 'paraphrase', query, wanted: [wanted] }))));
  });

  it('is large enough to hide a post and small enough to seed quickly', () => {
    expect(EVAL_QUERIES.length).toBe(40);
    expect(AGENT_TASKS.length).toBe(12);
    expect(POSTS.length).toBeGreaterThan(350);
    expect(POSTS.length).toBeLessThan(450);
  });
});
