import { describe, expect, it } from 'vitest';
import { cutTitle } from './cut-title';

describe('cutTitle', () => {
  it.each([
    ['', 0],
    ['abcd', 4],
    ['あい', 4],
    ['aあb', 4],
    // The last half-width character and the first wide one.
    ['\u10ff', 1],
    ['\u1100', 2],
  ])('leaves %j whole within %i units', (title, units) => {
    expect(cutTitle(title, units)).toEqual({ kind: 'whole', text: title });
  });

  it.each([
    ['abcde', 4, 'abcd', 'e'],
    ['あいう', 5, 'あい', 'う'],
    ['aあいb', 4, 'aあ', 'いb'],
    // A narrow character after a wide one that did not fit is not kept either.
    ['あいa', 3, 'あ', 'いa'],
    ['D1 のメモ', 3, 'D1', ' のメモ'],
    ['😀😀', 2, '😀', '😀'],
    ['\u1100', 1, '', '\u1100'],
  ])('cuts %j at %i units', (title, units, head, rest) => {
    expect(cutTitle(title, units)).toEqual({ kind: 'cut', head, rest });
  });
});
