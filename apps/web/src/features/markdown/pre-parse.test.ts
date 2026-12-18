import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import { describe, expect, it } from 'vitest';
import { prepareMarkdown } from './pre-parse';

describe('prepareMarkdown: a line-leading >>N stays a reply, not a nested quote', () => {
  it.each([
    ['>>5\nそれな', '\\>\\>5\nそれな'],
    ['>>5 それな', '\\>\\>5 それな'],
    ['   >>12', '   \\>\\>12'],
    ['> >>3 引用の中', '> \\>\\>3 引用の中'],
    ['- >>3 リストの中', '- \\>\\>3 リストの中'],
    ['>>> 5', '>>> 5'],
    ['>> 引用', '>> 引用'],
    ['> > x', '> > x'],
    ['    >>5 indented code', '    >>5 indented code'],
    ['本文 >>5', '本文 >>5'],
    ['＞＞5', '＞＞5'],
  ])('%j → %j', (input, expected) => {
    expect(prepareMarkdown(input)).toBe(expected);
  });

  it('leaves fenced code alone, both ``` and ~~~, until the matching fence', () => {
    const body = ['```', '>>5', '~~~', '>>6', '```', '>>7', '~~~~', '>>8', '```', '~~~~', '>>9'].join('\n');
    expect(prepareMarkdown(body)).toBe(['```', '>>5', '~~~', '>>6', '```', '\\>\\>7', '~~~~', '>>8', '```', '~~~~', '\\>\\>9'].join('\n'));
  });

  it('closes a fence only with a fence at least as long', () => {
    expect(prepareMarkdown(['````', '```', '>>1', '````', '>>2'].join('\n'))).toBe(['````', '```', '>>1', '````', '\\>\\>2'].join('\n'));
  });
});

describe('prepareMarkdown: containers deeper than the cap become text before parsing', () => {
  const max = MAX_RENDER_DEPTH;

  it.each([
    ['>', '> ', '\\>'],
    ['-', '- ', '\\-'],
    ['*', '* ', '\\*'],
    ['+', '+ ', '\\+'],
    ['1.', '1. ', '1\\.'],
    ['2)', '2) ', '2\\)'],
  ])('%s: the marker past the cap is escaped', (_name, marker, escaped) => {
    const deep = `${marker.repeat(max + 2)}x`;
    expect(prepareMarkdown(deep)).toBe(`${marker.repeat(max)}${escaped}${marker.slice(marker.trimEnd().length)}${marker}x`);
  });

  it('keeps nesting at the cap as it is', () => {
    const atCap = `${'> '.repeat(max)}x`;
    expect(prepareMarkdown(atCap)).toBe(atCap);
  });

  it('escapes once and leaves the rest of the line as text', () => {
    expect(prepareMarkdown(`${'>'.repeat(max + 3)} x`)).toBe(`${'>'.repeat(max)}\\>${'>'.repeat(2)} x`);
  });

  it('does not break a thematic break made of many markers', () => {
    const rule = Array.from({ length: max + 4 }, () => '-').join(' ');
    expect(prepareMarkdown(rule)).toBe(rule);
  });

  it('handles 19 000 nested markers in one line without recursion', () => {
    expect(prepareMarkdown('>'.repeat(19_000)).startsWith(`${'>'.repeat(max)}\\>`)).toBe(true);
    expect(prepareMarkdown(`${'- '.repeat(9_000)}x`).startsWith(`${'- '.repeat(max)}\\-`)).toBe(true);
  });

  it('leaves plain lines and empty input alone', () => {
    expect(prepareMarkdown('')).toBe('');
    expect(prepareMarkdown('a\n\nb')).toBe('a\n\nb');
    expect(prepareMarkdown('-x and 1.5 and >y')).toBe('-x and 1.5 and >y');
  });
});
