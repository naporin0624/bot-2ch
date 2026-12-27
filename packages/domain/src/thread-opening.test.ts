import { describe, expect, it } from 'vitest';
import type { PostNo } from './model';
import { lacksOpening, OPENING_EXCERPT_CHARS, OPENING_READ_CHARS, openingOf } from './thread-opening';

const nos = (...values: readonly number[]) => values as readonly PostNo[];

describe('lacksOpening', () => {
  it.each([
    [nos(1), false],
    [nos(1, 2, 3), false],
    [nos(3, 2, 1), false],
    [nos(2), true],
    [nos(11, 12), true],
    [nos(), false],
  ])('of a page with the posts %j is %s', (page, lacks) => {
    expect(lacksOpening(page)).toBe(lacks);
  });
});

describe('openingOf', () => {
  it('takes a short post whole', () => {
    expect(openingOf('猫の話をするスレ')).toEqual({ no: 1, excerpt: '猫の話をするスレ', truncated: false });
  });

  it('says so when it cuts, and only then', () => {
    expect(OPENING_EXCERPT_CHARS).toBe(200);
    expect(openingOf('あ'.repeat(200))).toEqual({ no: 1, excerpt: 'あ'.repeat(200), truncated: false });
    expect(openingOf('あ'.repeat(201))).toEqual({ no: 1, excerpt: 'あ'.repeat(200), truncated: true });
  });

  it('counts an emoji as one character and never halves it', () => {
    expect(openingOf('😺'.repeat(200))).toEqual({ no: 1, excerpt: '😺'.repeat(200), truncated: false });
    expect(openingOf(`${'a'.repeat(199)}😺😺`)).toEqual({ no: 1, excerpt: `${'a'.repeat(199)}😺`, truncated: true });
  });

  it.each(['', ' \n\n\t ', '\n'.repeat(201)])('has nothing to show of a post that starts with no text: %j', (start) => {
    expect(openingOf(start)).toBeUndefined();
  });

  it('needs one character more than it shows', () => {
    expect(OPENING_READ_CHARS).toBe(OPENING_EXCERPT_CHARS + 1);
  });
});
