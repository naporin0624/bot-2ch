import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import { describe, expect, it } from 'vitest';
import { MAX_DELIMITER_RUN, MAX_DELIMITERS, prepareMarkdown } from './pre-parse';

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
    expect(prepareMarkdown(['~~~~', '~~~', '>>1', '~~~~', '>>2'].join('\n'))).toBe(['~~~~', '~~~', '>>1', '~~~~', '\\>\\>2'].join('\n'));
    expect(prepareMarkdown(['```', '>>1', '`````', '>>2'].join('\n'))).toBe(['```', '>>1', '`````', '\\>\\>2'].join('\n'));
  });

  it.each([
    ['an indented fence (up to 3 spaces) opens', ['   ```', '>>1', '   ```', '>>2'], ['   ```', '>>1', '   ```', '\\>\\>2']],
    ['backticks after text open nothing', ['x ```', '>>1'], ['x ```', '\\>\\>1']],
  ])('%s', (_name, input, expected) => {
    expect(prepareMarkdown(input.join('\n'))).toBe(expected.join('\n'));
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

  it.each([
    ['spaced', Array.from({ length: max + 4 }, () => '-').join(' ')],
    ['double spaced', Array.from({ length: max + 4 }, () => '-').join('  ')],
    ['indented', `   ${Array.from({ length: max + 4 }, () => '*').join(' ')}`],
    ['with trailing spaces', `${Array.from({ length: max + 4 }, () => '-').join(' ')}  `],
  ])('does not break a %s thematic break made of many markers', (_name, rule) => {
    expect(prepareMarkdown(rule)).toBe(rule);
  });

  it('escapes deep quotes even when the line ends like a thematic break', () => {
    expect(prepareMarkdown(`${'>'.repeat(max + 1)} - - -`)).toBe(`${'>'.repeat(max)}\\> - - -`);
  });

  it.each([
    ['an indented first marker', `   ${'> '.repeat(max + 1)}x`, `   ${'> '.repeat(max)}\\> x`],
    ['a dash glued to text is no marker', `${'> '.repeat(max)}-x`, `${'> '.repeat(max)}-x`],
    ['a number glued to text is no marker', `${'> '.repeat(max)}1.5`, `${'> '.repeat(max)}1.5`],
    ['a multi-digit number is a marker', `${'> '.repeat(max)}12. x`, `${'> '.repeat(max)}12\\. x`],
  ])('%s', (_name, input, expected) => {
    expect(prepareMarkdown(input)).toBe(expected);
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

describe('prepareMarkdown: long emphasis delimiter runs are cut before parsing', () => {
  it.each(['*', '_', '~'])('keeps a run of %s up to MAX_DELIMITER_RUN and escapes the rest', (char) => {
    expect(prepareMarkdown(char.repeat(MAX_DELIMITER_RUN))).toBe(char.repeat(MAX_DELIMITER_RUN));
    expect(prepareMarkdown(`a${char.repeat(MAX_DELIMITER_RUN + 2)}b`)).toBe(`a${char.repeat(MAX_DELIMITER_RUN)}\\${char}\\${char}b`);
  });

  it('cuts every run on a line, and leaves fenced code alone', () => {
    const run = '*'.repeat(MAX_DELIMITER_RUN + 1);
    expect(prepareMarkdown(`${run}x${run}`)).toBe(`${'*'.repeat(MAX_DELIMITER_RUN)}\\*x${'*'.repeat(MAX_DELIMITER_RUN)}\\*`);
    expect(prepareMarkdown(['```', run, '```'].join('\n'))).toBe(['```', run, '```'].join('\n'));
  });

  it('cuts a mixed run like *_*_ too', () => {
    const mixed = '*_'.repeat(MAX_DELIMITER_RUN);
    expect(prepareMarkdown(mixed)).toBe(mixed.slice(0, MAX_DELIMITER_RUN) + mixed.slice(MAX_DELIMITER_RUN).replace(/./g, '\\$&'));
  });

  it('does not touch short mixed runs', () => {
    expect(prepareMarkdown('**bold** __b__ ~~del~~ *_x_*')).toBe('**bold** __b__ ~~del~~ *_x_*');
  });

  it('is twice the render depth', () => {
    expect(MAX_DELIMITER_RUN).toBe(MAX_RENDER_DEPTH * 2);
  });
});

describe('prepareMarkdown: a body has a budget of emphasis delimiters', () => {
  it('keeps the first MAX_DELIMITERS and escapes the rest, across lines', () => {
    const half = '*a'.repeat(MAX_DELIMITERS / 2);
    const body = [half, half, '*b_c~'].join('\n');
    expect(prepareMarkdown(body)).toBe([half, half, '\\*b\\_c\\~'].join('\n'));
  });

  it('leaves escaped delimiters alone and does not count them', () => {
    const body = `${'\\*'.repeat(MAX_DELIMITERS + 10)} **x**`;
    expect(prepareMarkdown(body)).toBe(body);
  });

  it('does not spend the budget inside fenced code', () => {
    const fenced = ['```', '*'.repeat(MAX_DELIMITERS + 5), '```'];
    expect(prepareMarkdown([...fenced, '**x**'].join('\n'))).toBe([...fenced, '**x**'].join('\n'));
  });

  it('is 256', () => {
    expect(MAX_DELIMITERS).toBe(256);
  });
});
