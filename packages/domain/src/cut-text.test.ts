import { describe, expect, it } from 'vitest';
import { cutAt, LINE_CHARS, lineOf } from './cut-text';

describe('cutAt', () => {
  it.each([
    ['0123456789', 0, 10, '0123456789'],
    ['0123456789', 0, 4, '0123…'],
    ['0123456789', 3, 4, '…3456…'],
    ['0123456789', 6, 4, '…6789'],
    ['𩸽𩸽𩸽', 1, 1, '…𩸽…'],
  ])('%j from %i, %i characters → %j', (text, start, width, expected) => {
    expect(cutAt(text, start, width)).toBe(expected);
  });
});

describe('lineOf', () => {
  it('keeps a short text on one line, without the space around it', () => {
    expect(lineOf('  one\ntwo\r\n\n')).toBe('one two');
  });

  it('cuts a long one', () => {
    expect(LINE_CHARS).toBe(80);
    expect(lineOf('あ'.repeat(80))).toBe('あ'.repeat(80));
    expect(lineOf('あ'.repeat(81))).toBe(`${'あ'.repeat(80)}…`);
  });
});
