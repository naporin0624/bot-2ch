import { describe, expect, it } from 'vitest';
import { type Budget, MAX_BLOCK_CHARS, MAX_BLOCK_LINES, MAX_LINE_CHARS, MAX_POST_CHARS, MAX_PREVIEW_CHARS, decide, initialBudget } from './budget';

const lines = (count: number, width = 1): string => Array.from({ length: count }, () => 'x'.repeat(width)).join('\n');
const budget = (charsLeft: number): Budget => ({ charsLeft });

describe('caps', () => {
  it('pins the measured limits', () => {
    expect({ MAX_LINE_CHARS, MAX_BLOCK_CHARS, MAX_BLOCK_LINES, MAX_POST_CHARS }).toEqual({ MAX_LINE_CHARS: 500, MAX_BLOCK_CHARS: 4000, MAX_BLOCK_LINES: 400, MAX_POST_CHARS: 8000 });
    expect(initialBudget).toEqual({ charsLeft: MAX_POST_CHARS });
    expect(MAX_PREVIEW_CHARS).toBe(MAX_BLOCK_CHARS);
  });
});

describe('decide', () => {
  it.each([
    ['a short block', 'const a = 1;', initialBudget, { kind: 'highlight', budget: budget(MAX_POST_CHARS - 12) }],
    ['an empty block (every block costs at least one char)', '', initialBudget, { kind: 'highlight', budget: budget(MAX_POST_CHARS - 1) }],
    ['a line of exactly MAX_LINE_CHARS', 'x'.repeat(500), initialBudget, { kind: 'highlight', budget: budget(MAX_POST_CHARS - 500) }],
    ['a line one over MAX_LINE_CHARS', 'x'.repeat(501), initialBudget, { kind: 'plain', reason: 'lineChars', budget: initialBudget }],
    ['a long line after a short one', `a\n${'x'.repeat(501)}`, initialBudget, { kind: 'plain', reason: 'lineChars', budget: initialBudget }],
    ['exactly MAX_BLOCK_LINES lines', lines(400), initialBudget, { kind: 'highlight', budget: budget(MAX_POST_CHARS - 799) }],
    ['one line over MAX_BLOCK_LINES', lines(401), initialBudget, { kind: 'plain', reason: 'blockLines', budget: initialBudget }],
    ['exactly MAX_BLOCK_CHARS', lines(10, 399).padEnd(4000, 'x').slice(0, 4000), initialBudget, { kind: 'highlight', budget: budget(MAX_POST_CHARS - 4000) }],
    ['one char over MAX_BLOCK_CHARS', `${lines(10, 399)}${'x'.repeat(10)}`, initialBudget, { kind: 'plain', reason: 'blockChars', budget: initialBudget }],
    ['a block that fits the rest exactly', 'abc', budget(3), { kind: 'highlight', budget: budget(0) }],
    ['a block one char over the rest', 'abcd', budget(3), { kind: 'plain', reason: 'postChars', budget: budget(3) }],
    ['an empty block with one char left', '', budget(1), { kind: 'highlight', budget: budget(0) }],
    ['an empty block with nothing left', '', budget(0), { kind: 'plain', reason: 'postChars', budget: budget(0) }],
  ])('%s', (_name, source, before, expected) => {
    expect(decide(before, source)).toEqual(expected);
  });

  it('checks MAX_BLOCK_CHARS before the line caps', () => {
    expect(decide(initialBudget, 'x'.repeat(4001))).toEqual({ kind: 'plain', reason: 'blockChars', budget: initialBudget });
  });

  it('spends the post budget block by block', () => {
    const block = `${lines(10, 399)}x`;
    expect(block).toHaveLength(MAX_BLOCK_CHARS);
    const first = decide(initialBudget, block);
    const second = decide(first.budget, block);
    const third = decide(second.budget, 'a');
    expect([first.kind, second.kind, third.kind]).toEqual(['highlight', 'highlight', 'plain']);
    expect(third.budget).toEqual(budget(0));
  });
});
