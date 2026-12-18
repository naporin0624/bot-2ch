import { describe, expect, it } from 'vitest';
import { MAX_POST_CHARS } from './budget';
import { MAX_PAGE_CHARS, codeCharsBound, pageAllowances } from './page-budget';

describe('codeCharsBound', () => {
  it.each([
    ['prose', 'hello **world**', 0],
    ['an empty body', '', 0],
    ['inline code', 'a `b` c ``d``', 0],
    ['a backtick fence', 'ab\n```js\nx\n```', 11],
    ['a tilde fence', '~~~\ny\n~~~', 9],
    ['a fence at the start', '```\n', 4],
    ['two fences (from the first)', 'p\n```\na\n```\nq\n~~~\nb\n~~~', 21],
  ])('%s', (_name, markdown, expected) => {
    expect(codeCharsBound(markdown)).toBe(expected);
  });
});

describe('pageAllowances', () => {
  it('pins the page cap', () => {
    expect(MAX_PAGE_CHARS).toBe(24_000);
  });

  it('gives every post the post cap while the page has room', () => {
    expect(pageAllowances([0, 100, 0])).toEqual([MAX_POST_CHARS, MAX_POST_CHARS, MAX_POST_CHARS]);
  });

  it('spends at most the allowance per post, so later posts get what is left', () => {
    expect(pageAllowances([20_000, 20_000, 20_000, 20_000, 0])).toEqual([MAX_POST_CHARS, MAX_POST_CHARS, MAX_POST_CHARS, 0, 0]);
  });

  it('gives a post the rest when less than the post cap is left', () => {
    expect(pageAllowances([MAX_POST_CHARS, MAX_POST_CHARS, 7000, 0])).toEqual([MAX_POST_CHARS, MAX_POST_CHARS, MAX_POST_CHARS, 1000]);
  });

  it('keeps earlier allowances when posts are appended', () => {
    const posts = [9000, 0, 5000];
    expect(pageAllowances([...posts, 9000]).slice(0, posts.length)).toEqual(pageAllowances(posts));
  });

  it('gives nothing for an empty page', () => {
    expect(pageAllowances([])).toEqual([]);
  });
});
