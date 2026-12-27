import { describe, expect, it } from 'vitest';
import type { PostNo, ThreadID } from './model';
import { MAX_OUTLINE_CORRECTIONS, MAX_OUTLINE_QUESTIONS, MAX_OUTLINE_REPLIED, markCorrected, outlineLinksOf, outlinePostNos } from './thread-outline';
import type { ThreadLinks } from './thread-outline';

const A = 'A' as ThreadID;
const B = 'B' as ThreadID;
const no = (value: number) => value as PostNo;
const upTo = (count: number) => Array.from({ length: count }, (_, index) => no(index + 1));
const links = (fields: Partial<ThreadLinks> = {}): ThreadLinks => ({ questions: [], corrections: [], replied: [], ...fields });
const corrected = (...pairs: readonly (readonly [number, number])[]) => outlineLinksOf(links({ corrections: pairs.map(([target, by]) => ({ no: no(target), by: no(by) })) })).corrections;

describe('outlineLinksOf', () => {
  it('has nothing to say about a thread without links', () => {
    const none = { items: [], omitted: 0 };

    expect(outlineLinksOf(links())).toEqual({ questions: none, corrections: none, mostReplied: none });
  });

  it('keeps the newest questions, oldest first, and counts the rest', () => {
    const questions = upTo(MAX_OUTLINE_QUESTIONS + 2).map((n) => ({ no: n, answeredBy: [] }));

    const { items, omitted } = outlineLinksOf(links({ questions })).questions;

    expect(items.map((question) => question.no)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(omitted).toBe(2);
  });

  it.each([
    ['one correction', [[3, 10]], [{ no: 3, validNow: [10] }]],
    ['a corrected correction, by its end', [[3, 10], [10, 20]], [{ no: 3, validNow: [20] }]], // prettier-ignore
    ['two corrections of parts', [[3, 12], [3, 10]], [{ no: 3, validNow: [10, 12] }]], // prettier-ignore
    ['two that one post corrected', [[3, 10], [3, 12], [10, 20], [12, 20]], [{ no: 3, validNow: [20] }]], // prettier-ignore
    ['two posts corrected at once', [[7, 9], [3, 9]], [{ no: 3, validNow: [9] }, { no: 7, validNow: [9] }]], // prettier-ignore
  ] as const)('tells what is valid now after %s', (_, pairs, items) => {
    expect(corrected(...pairs)).toEqual({ items, omitted: 0 });
  });

  it('keeps the newest corrected posts and counts the rest', () => {
    const pairs = upTo(MAX_OUTLINE_CORRECTIONS + 1).map((n) => [n, n + 100] as const);

    const { items, omitted } = corrected(...pairs);

    expect(items.map((correction) => correction.no)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(omitted).toBe(1);
  });

  it('puts the most replied first, the earlier of equals first, and leaves out a single reply', () => {
    const replied = [
      [4, 1],
      [9, 2],
      [6, 5],
      [5, 2],
    ].map(([target, replies]) => ({ no: no(target ?? 0), replies: replies ?? 0 }));

    expect(outlineLinksOf(links({ replied })).mostReplied).toEqual({
      items: [
        { no: 6, replies: 5 },
        { no: 5, replies: 2 },
        { no: 9, replies: 2 },
      ],
      omitted: 0,
    });
  });

  it('counts the replied posts past the limit', () => {
    const replied = upTo(MAX_OUTLINE_REPLIED + 3).map((n) => ({ no: n, replies: 2 }));

    expect(outlineLinksOf(links({ replied })).mostReplied).toMatchObject({ items: upTo(MAX_OUTLINE_REPLIED).map((n) => ({ no: n })), omitted: 3 });
  });
});

describe('markCorrected', () => {
  it('tells what is valid now for every post shown, a corrected correction too', () => {
    const posts = [1, 10, 20].map((n) => ({ no: no(n), author: { name: 'a', trip: null }, createdAt: 0, excerpt: 'x' }));
    const corrections = [
      { no: no(1), by: no(10) },
      { no: no(10), by: no(20) },
    ];

    expect(markCorrected(corrections, posts)).toEqual(posts.map((post, index) => ({ ...post, validNow: [[20], [20], []][index] })));
  });
});

describe('outlinePostNos', () => {
  it('starts with post 1 even when nothing is linked', () => {
    expect(outlinePostNos(A, outlineLinksOf(links()))).toEqual([1]);
  });

  it('names each post once, in order: questions, the last answer here, the last valid post, the replied ones', () => {
    const outline = outlineLinksOf({
      questions: [
        {
          no: no(30),
          answeredBy: [
            { threadID: A, no: no(31) },
            { threadID: A, no: no(32) },
            { threadID: A, no: no(33) },
            { threadID: B, no: no(99) },
          ],
        },
        { no: no(8), answeredBy: [] },
      ],
      corrections: [
        { no: no(5), by: no(11) },
        { no: no(5), by: no(12) },
      ],
      replied: [
        { no: no(8), replies: 3 },
        { no: no(20), replies: 2 },
      ],
    });

    expect(outlinePostNos(A, outline)).toEqual([1, 8, 12, 20, 30, 33]);
  });
});
