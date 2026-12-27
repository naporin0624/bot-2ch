import { describe, expect, it } from 'vitest';
import { holdsWords, startAround } from './match-excerpt';

const filler = (length: number): string => 'あ'.repeat(length);

describe('holdsWords', () => {
  it.each([
    ['the Cache is warm', ['cache'], true],
    ['the cache is warm', ['CACHE', 'warm'], true],
    ['the cache is warm', ['cache', 'cold'], false],
    ['ΣΟΦΟΣ', ['σοφος'], true],
    ['anything', [], true],
  ])('%j holds %j: %s', (text, words, expected) => {
    expect(holdsWords(text, words)).toBe(expected);
  });
});

describe('startAround', () => {
  it('stays at the start when the first characters hold every word', () => {
    expect(startAround(`needle${filler(500)}needle`, ['needle'], 280)).toBe(0);
  });

  it('puts the word in the middle', () => {
    const text = `${filler(400)}needle${filler(400)}`;

    expect(startAround(text, ['needle'], 280)).toBe(400 - 137);
  });

  it('counts characters, not UTF-16 units', () => {
    expect(startAround(`${'𩸽'.repeat(400)}needle${filler(400)}`, ['needle'], 280)).toBe(400 - 137);
  });

  it('does not run past the end of the text', () => {
    expect(startAround(`${filler(400)}needle`, ['needle'], 280)).toBe(406 - 280);
  });

  it('takes the place that holds the most words', () => {
    const text = `${filler(300)}one${filler(400)}two three${filler(300)}`;

    expect(startAround(text, ['one', 'two', 'three'], 280)).toBe(703 - 138);
  });

  it('takes the first of two places that hold as many', () => {
    expect(startAround(`${filler(300)}one${filler(400)}two${filler(300)}`, ['two', 'one'], 280)).toBe(703 - 138);
    expect(startAround(`one${filler(400)}two${filler(300)}`, ['two', 'one'], 280)).toBe(0);
  });

  it('looks at the first place of each word only, and nowhere for a word that is missing', () => {
    const text = `${filler(300)}one${filler(400)}two${filler(400)}one two`;

    expect(startAround(text, ['missing', 'one', 'two'], 280)).toBe(300 - 138);
  });

  it.each([80, 81, 101])('shows the start of a word of %i characters that does not fit', (length) => {
    const word = `x${'y'.repeat(length - 1)}`;

    expect(startAround(`${filler(400)}${word}${filler(400)}`, [word], 80)).toBe(400);
  });

  it('looks for the whole of a word that does not fit', () => {
    const start = 'y'.repeat(80);

    expect(startAround(`${filler(100)}${start}${filler(200)}${start}z${filler(200)}`, [`${start}z`], 80)).toBe(380);
  });

  it('finds a word whatever its case', () => {
    expect(startAround(`${filler(400)}NEEDLE${filler(400)}`, ['needle'], 280)).toBe(400 - 137);
  });

  it('stays at the start when no word is there, or the text is short', () => {
    expect(startAround(filler(500), ['needle'], 280)).toBe(0);
    expect(startAround(`${filler(100)}needle`, ['needle'], 280)).toBe(0);
  });
});
