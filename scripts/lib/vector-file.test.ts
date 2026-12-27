import { describe, expect, it } from 'vitest';
import { formatVectors, parseVectors, roundVector, vectorKey } from './vector-file';

describe('vectorKey', () => {
  it('depends on the model and on the text', () => {
    expect(vectorKey('m', 'a')).toMatch(/^[0-9a-f]{24}$/);
    expect(vectorKey('m', 'a')).toBe(vectorKey('m', 'a'));
    expect(new Set([vectorKey('m', 'a'), vectorKey('m', 'b'), vectorKey('n', 'a'), vectorKey('ma', '')]).size).toBe(4);
  });
});

describe('roundVector', () => {
  it('scales the largest number, of either sign, to 127', () => {
    expect(roundVector([0.5, -1, 0.25])).toEqual([64, -127, 32]);
    expect(roundVector([2, 1])).toEqual([127, 64]);
  });

  it('leaves a vector of zeros alone', () => {
    expect(roundVector([0, 0])).toEqual([0, 0]);
  });
});

describe('the file', () => {
  const vectors = new Map([
    ['b', [1, -127, 0]],
    ['a', [127, 2, -3]],
  ]);

  it('reads back what was written', () => {
    expect(parseVectors(formatVectors(vectors))).toEqual(vectors);
  });

  it('has one line per text, in the order of the keys', () => {
    expect(formatVectors(vectors)).toBe('a fwL9\nb AYEA\n');
    expect(formatVectors(new Map([...vectors].toReversed()))).toBe('a fwL9\nb AYEA\n');
  });

  it('is empty without vectors', () => {
    expect(parseVectors('')).toEqual(new Map());
  });
});
