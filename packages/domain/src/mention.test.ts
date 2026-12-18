import { describe, expect, it } from 'vitest';
import { MAX_MENTIONS_PER_POST, mentionPattern, parseMentions, tripSchema } from './mention';
import type { Trip } from './model';

const T1 = 'AbCdEfGhIj';
const T2 = 'k-_0123456';
const trip = (value: string) => value as Trip;

describe('parseMentions', () => {
  it.each<{ name: string; body: string; own: string | null; expected: readonly string[] }>([
    { name: 'one mention', body: `hi @◆${T1}`, own: null, expected: [T1] },
    { name: 'full-width ＠', body: `＠◆${T1} さん`, own: null, expected: [T1] },
    { name: 'order of first appearance, duplicates dropped', body: `@◆${T2} @◆${T1} @◆${T2}`, own: null, expected: [T2, T1] },
    { name: 'an 11th trip character is not a mention', body: `@◆${T1}x`, own: null, expected: [] },
    { name: 'a trailing - or _ is a trip character too', body: `@◆${T1}- @◆${T1}_`, own: null, expected: [] },
    { name: 'punctuation ends it', body: `@◆${T1}、@◆${T2}.`, own: null, expected: [T1, T2] },
    { name: 'nine characters are not a trip', body: '@◆AbCdEfGhI', own: null, expected: [] },
    { name: 'no @', body: `◆${T1}`, own: null, expected: [] },
    { name: 'a look-alike diamond is not ◆', body: `@♦${T1}`, own: null, expected: [] },
    { name: 'own trip is left out', body: `@◆${T1} @◆${T2}`, own: T1, expected: [T2] },
    { name: 'own trip only', body: `@◆${T1}`, own: T1, expected: [] },
    { name: 'glued to text before it', body: `mail@◆${T1}`, own: null, expected: [T1] },
  ])('$name', ({ body, own, expected }) => {
    expect(parseMentions(body, own === null ? null : trip(own))).toEqual(expected);
  });

  it(`keeps the first ${MAX_MENTIONS_PER_POST} distinct trips`, () => {
    const trips = Array.from({ length: MAX_MENTIONS_PER_POST + 3 }, (_, i) => `AAAAAAA${String(i).padStart(3, '0')}`);
    const body = trips.map((value) => `@◆${value}`).join(' ');

    expect(parseMentions(body, null)).toEqual(trips.slice(0, MAX_MENTIONS_PER_POST));
    expect(MAX_MENTIONS_PER_POST).toBe(16);
  });

  it('counts the cap after duplicates and the own trip are dropped', () => {
    const trips = Array.from({ length: MAX_MENTIONS_PER_POST }, (_, i) => `BBBBBBB${String(i).padStart(3, '0')}`);
    const body = [`@◆${T1}`, `@◆${trips[0]}`, ...trips.map((value) => `@◆${value}`)].join(' ');

    expect(parseMentions(body, trip(T1))).toEqual(trips);
  });
});

describe('mentionPattern', () => {
  it('captures the trip in group 1 and is a fresh global regex per call', () => {
    const pattern = mentionPattern();
    expect(Array.from(`@◆${T1} @◆${T2}`.matchAll(pattern), (match) => [match.index, match[0], match[1]])).toEqual([
      [0, `@◆${T1}`, T1],
      [13, `@◆${T2}`, T2],
    ]);
    expect(mentionPattern()).not.toBe(pattern);
    expect(pattern.flags).toBe('g');
  });
});

describe('tripSchema', () => {
  it.each([T1, T2, '0000000000'])('accepts %s', (value) => {
    expect(tripSchema.safeParse(value).success).toBe(true);
  });

  it('says what a trip is', () => {
    expect(tripSchema.safeParse('x').error?.issues.map((issue) => issue.message)).toEqual(['must be the 10 characters after ◆']);
  });

  it.each(['', 'AbCdEfGhI', 'AbCdEfGhIjk', '◆AbCdEfGhI', 'AbCdEfGh+/', ' AbCdEfGhI'])('rejects %j', (value) => {
    expect(tripSchema.safeParse(value).success).toBe(false);
  });
});
