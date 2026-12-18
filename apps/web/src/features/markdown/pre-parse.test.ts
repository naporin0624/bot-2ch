import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import { describe, expect, it } from 'vitest';
import { FENCED_MAX_DELIMITERS, FENCED_MAX_DEPTH, FENCED_MAX_RUN, MAX_DELIMITER_RUN, MAX_DELIMITERS, initialPreParse, lineKinds, prepareMarkdown, step } from './pre-parse';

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

  it.each([
    ['a quote run indented 4 under a list item', `- a\n    ${'>'.repeat(max + 3)} x`, `- a\n    ${'>'.repeat(max)}\\>>> x`],
    ['spaced quotes indented 4 under a numbered item', `10. a\n    ${'> '.repeat(max + 1)}x`, `10. a\n    ${'> '.repeat(max)}\\> x`],
    ['quotes indented 8 under a tab-led item', `-\ta\n        ${'>'.repeat(max + 1)} x`, `-\ta\n        ${'>'.repeat(max)}\\> x`],
    ['a tab before the quotes', `\t${'>'.repeat(max + 1)} x`, `\t${'>'.repeat(max)}\\> x`],
    ['an indent of 4 after a container marker', `> - a\n>     ${'>'.repeat(max + 1)} x`, `> - a\n>     ${'>'.repeat(max - 1)}\\>> x`],
    ['list markers indented 4 deep inside each other', `- a\n${Array.from({ length: max + 1 }, () => '-').join('    ')} x`, `- a\n${Array.from({ length: max }, () => '-').join('    ')}    \\- x`],
  ])('counts container markers at any indent (the parser reads indents relative to the item): %s', (_name, input, expected) => {
    expect(prepareMarkdown(input)).toBe(expected);
  });

  it.each([
    ['indented 4', `    ${Array.from({ length: max + 4 }, () => '-').join(' ')}`],
    ['indented by a tab', `\t${Array.from({ length: max + 4 }, () => '*').join(' ')}`],
  ])('leaves a thematic break %s alone too', (_name, rule) => {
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

describe('prepareMarkdown: long emphasis delimiter runs are cut before parsing', () => {
  it.each(['*', '_', '~'])('keeps a run of %s up to MAX_DELIMITER_RUN and escapes the rest', (char) => {
    expect(prepareMarkdown(char.repeat(MAX_DELIMITER_RUN))).toBe(char.repeat(MAX_DELIMITER_RUN));
    expect(prepareMarkdown(`a${char.repeat(MAX_DELIMITER_RUN + 2)}b`)).toBe(`a${char.repeat(MAX_DELIMITER_RUN)}\\${char}\\${char}b`);
  });

  it('cuts every run on a line', () => {
    const run = '*'.repeat(MAX_DELIMITER_RUN + 1);
    const cut = `${'*'.repeat(MAX_DELIMITER_RUN)}\\*`;
    expect(prepareMarkdown(`${run}x${run}`)).toBe(`${cut}x${cut}`);
  });

  it('leaves real code runs alone but cuts one past FENCED_MAX_RUN (a fence the parser reads differently must not let it through)', () => {
    const banner = `/${'*'.repeat(80)}/ ${'_'.repeat(40)} ${'~'.repeat(FENCED_MAX_RUN)}`;
    expect(prepareMarkdown(['```', banner, '```'].join('\n'))).toBe(['```', banner, '```'].join('\n'));
    const run = '*'.repeat(FENCED_MAX_RUN + 1);
    const cut = `${'*'.repeat(FENCED_MAX_RUN)}\\*`;
    expect(prepareMarkdown(['```', run, '```'].join('\n'))).toBe(['```', cut, '```'].join('\n'));
  });

  it('cuts a run in an info string past FENCED_MAX_RUN but keeps the fence run itself', () => {
    const run = '*'.repeat(FENCED_MAX_RUN + 1);
    const cut = `${'*'.repeat(FENCED_MAX_RUN)}\\*`;
    expect(prepareMarkdown([`  ~~~ ${'*'.repeat(FENCED_MAX_RUN)}`, '~~~'].join('\n'))).toBe([`  ~~~ ${'*'.repeat(FENCED_MAX_RUN)}`, '~~~'].join('\n'));
    expect(prepareMarkdown([`  ~~~ ${run}`, '>>1', '~~~', '>>2'].join('\n'))).toBe([`  ~~~ ${cut}`, '>>1', '~~~', '\\>\\>2'].join('\n'));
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
    const fenced = ['```', '*a'.repeat(MAX_DELIMITERS + 5), '```'];
    expect(prepareMarkdown([...fenced, '**x**'].join('\n'))).toBe([...fenced, '**x**'].join('\n'));
  });

  it('is 256', () => {
    expect(MAX_DELIMITERS).toBe(256);
  });
});

describe('prepareMarkdown: what the pre-parser takes for fenced code has a budget of its own', () => {
  it('keeps FENCED_MAX_DELIMITERS delimiters across code lines and escapes the rest', () => {
    const half = '*a'.repeat(FENCED_MAX_DELIMITERS / 2);
    const body = ['```', half, half, '*b_c~', '```', '*x*'].join('\n');
    expect(prepareMarkdown(body)).toBe(['```', half, half, '\\*b\\_c\\~', '```', '*x*'].join('\n'));
  });

  it('charges an info string to the code budget, not to the text budget', () => {
    const info = '*a'.repeat(FENCED_MAX_DELIMITERS / 2);
    expect(prepareMarkdown([`~~~ ${info}`, info, '*b', '~~~'].join('\n'))).toBe([`~~~ ${info}`, info, '\\*b', '~~~'].join('\n'));
    expect(step(initialPreParse, '~~~ *a*').state).toEqual({ fence: { kind: 'inFence', char: '~', length: 3 }, left: MAX_DELIMITERS, codeLeft: FENCED_MAX_DELIMITERS - 2 });
  });

  it('is 4096', () => {
    expect(FENCED_MAX_DELIMITERS).toBe(4096);
  });
});

describe('prepareMarkdown: a leading byte order mark is dropped as the parser drops it', () => {
  it.each([
    ['before a fence', '\uFEFF```\n```\n*a*', '```\n```\n*a*'],
    ['before text', '\uFEFF>>5', '\\>\\>5'],
    ['only the first one', '\uFEFF\uFEFFx', '\uFEFFx'],
    ['none later in the body', 'x\uFEFFy', 'x\uFEFFy'],
  ])('%s', (_name, input, expected) => {
    expect(prepareMarkdown(input)).toBe(expected);
  });

  it('reads the lines after it as the parser does', () => {
    expect(lineKinds(`\uFEFF\`\`\`\n\`\`\`\n${'*a'.repeat(3)}`)).toEqual(['open', 'close', 'text']);
  });
});

describe('prepareMarkdown: the pre-parser agrees with the parser on where fenced code is', () => {
  const max = MAX_RENDER_DEPTH;
  const deep = `${'>'.repeat(max + 3)} x`;
  const capped = `${'>'.repeat(max)}\\>${'>'.repeat(2)} x`;

  it('leaves a tilde fence longer than MAX_DELIMITER_RUN as it is, so a shorter fence does not close it', () => {
    const open = '~'.repeat(MAX_DELIMITER_RUN + 5);
    const shorter = '~'.repeat(MAX_DELIMITER_RUN);
    expect(prepareMarkdown([open, shorter, '>>1'].join('\n'))).toBe([open, shorter, '>>1'].join('\n'));
    expect(prepareMarkdown([open, 'code', open, deep].join('\n'))).toBe([open, 'code', open, capped].join('\n'));
  });

  it('leaves a backtick fence longer than MAX_DELIMITER_RUN as it is', () => {
    const open = '`'.repeat(MAX_DELIMITER_RUN + 5);
    expect(prepareMarkdown([open, '>>1', open, '>>2'].join('\n'))).toBe([open, '>>1', open, '\\>\\>2'].join('\n'));
  });

  it('opens a fence after the delimiter budget is spent, without escaping it', () => {
    const spent = '*a'.repeat(MAX_DELIMITERS);
    expect(prepareMarkdown([spent, '~~~', '>>1', '~~~', deep].join('\n'))).toBe([spent, '~~~', '>>1', '~~~', capped].join('\n'));
  });

  it('leaves real quoted code alone but caps containers past FENCED_MAX_DEPTH in what it takes for fenced code', () => {
    expect(prepareMarkdown(['~~~', deep, `${'> '.repeat(FENCED_MAX_DEPTH)}x`, '~~~'].join('\n'))).toBe(['~~~', deep, `${'> '.repeat(FENCED_MAX_DEPTH)}x`, '~~~'].join('\n'));
    const tooDeep = `${'>'.repeat(FENCED_MAX_DEPTH + 2)} x`;
    expect(prepareMarkdown(['~~~', tooDeep, '~~~'].join('\n'))).toBe(['~~~', `${'>'.repeat(FENCED_MAX_DEPTH)}\\>> x`, '~~~'].join('\n'));
  });

  it('keeps a line-leading >>N in code as written', () => {
    expect(prepareMarkdown(['~~~', '>>1', '>>>>>>>>>>>>1', '~~~'].join('\n'))).toBe(['~~~', '>>1', '>>>>>>>>>>>>1', '~~~'].join('\n'));
  });

  it('is looser in code than outside (64 containers, 256 delimiters in a run)', () => {
    expect([FENCED_MAX_DEPTH, FENCED_MAX_RUN]).toEqual([64, 256]);
  });

  it.each([
    ['a backtick in a backtick info string is no fence', ['``` a`b', '>>1'], ['``` a`b', '\\>\\>1']],
    ['a backtick in a tilde info string still opens', ['~~~ a`b', '>>1', '~~~', '>>2'], ['~~~ a`b', '>>1', '~~~', '\\>\\>2']],
    ['a closing fence with text after it is code', ['```', '``` x', '>>1', '```', '>>2'], ['```', '``` x', '>>1', '```', '\\>\\>2']],
    ['a closing fence may end with spaces and tabs', ['~~~', '~~~ \t', '>>1'], ['~~~', '~~~ \t', '\\>\\>1']],
    ['a closing fence may be indented up to 3 spaces', ['~~~', '   ~~~', '>>1'], ['~~~', '   ~~~', '\\>\\>1']],
    ['a closing fence indented 4 spaces is code', ['~~~', '    ~~~', '>>1', '~~~', '>>2'], ['~~~', '    ~~~', '>>1', '~~~', '\\>\\>2']],
    ['the other fence char does not close', ['~~~', '```', '>>1', '~~~', '>>2'], ['~~~', '```', '>>1', '~~~', '\\>\\>2']],
    ['an opening fence with an info string keeps it', ['``` ts', '*x*', '```'], ['``` ts', '*x*', '```']],
    ['a fence is 3 chars at least', ['~~', '>>1'], ['~~', '\\>\\>1']],
    ['an info string may hold any character, a line separator too', ['~~~ a b', '>>1', '~~~', '>>2'], ['~~~ a b', '>>1', '~~~', '\\>\\>2']],
    ['a backtick after the info string is no fence either', ['```a ` b', '>>1'], ['```a ` b', '\\>\\>1']],
    ['a closing fence may be longer', ['~~~', '~~~~~', '>>1'], ['~~~', '~~~~~', '\\>\\>1']],
  ])('%s', (_name, input, expected) => {
    expect(prepareMarkdown(input.join('\n'))).toBe(expected.join('\n'));
  });

  it('keeps every line separator as written and closes a fence before \\r\\n or \\r', () => {
    expect(prepareMarkdown('~~~\r\n>>1\r\n~~~\r\n>>2\r>>3\n')).toBe('~~~\r\n>>1\r\n~~~\r\n\\>\\>2\r\\>\\>3\n');
  });

  it('reads each line as text, a fence opener, code or a fence closer', () => {
    expect(lineKinds(['a', '``` ts', 'b', '```', '~~~', 'c'].join('\n'))).toEqual(['text', 'open', 'code', 'close', 'open', 'code']);
    expect(lineKinds('')).toEqual(['text']);
  });

  it('starts outside a fence with the whole budget', () => {
    expect(initialPreParse).toEqual({ fence: { kind: 'outside' }, left: MAX_DELIMITERS, codeLeft: FENCED_MAX_DELIMITERS });
  });

  it('records the fence an opener starts; an info string and code spend only the code budget', () => {
    expect(step(initialPreParse, '  ~~~~ *a*')).toEqual({ state: { fence: { kind: 'inFence', char: '~', length: 4 }, left: MAX_DELIMITERS, codeLeft: FENCED_MAX_DELIMITERS - 2 }, line: '  ~~~~ *a*' });
    expect(step(initialPreParse, '````')).toEqual({ state: { fence: { kind: 'inFence', char: '`', length: 4 }, left: MAX_DELIMITERS, codeLeft: FENCED_MAX_DELIMITERS }, line: '````' });
    expect(step({ fence: { kind: 'inFence', char: '`', length: 3 }, left: 1, codeLeft: 2 }, '```')).toEqual({ state: { fence: { kind: 'outside' }, left: 1, codeLeft: 2 }, line: '```' });
    expect(step({ fence: { kind: 'inFence', char: '`', length: 3 }, left: 1, codeLeft: 2 }, '*a*b*')).toEqual({
      state: { fence: { kind: 'inFence', char: '`', length: 3 }, left: 1, codeLeft: 0 },
      line: '*a*b\\*',
    });
    expect(step(initialPreParse, '*a*').state.left).toBe(MAX_DELIMITERS - 2);
  });

  it('uses MAX_RENDER_DEPTH unless told otherwise', () => {
    expect(step(initialPreParse, '> > > x', 2).line).toBe('> > \\> x');
    expect(step(initialPreParse, `${'> '.repeat(max + 1)}x`).line).toBe(`${'> '.repeat(max)}\\> x`);
    expect(prepareMarkdown('> > > x', 2)).toBe('> > \\> x');
  });
});
