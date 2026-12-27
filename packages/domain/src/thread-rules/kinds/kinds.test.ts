import { describe, expect, it } from 'vitest';
import type { BoundRule, PostFacts, RuleKind } from '../define-rule-kind';
import { RULE_KINDS } from '../rule-kinds';
import { attachmentRule } from './attachment';
import { fieldsRule } from './fields';
import { kindRule } from './kind';
import { lengthRule } from './length';
import { linesRule } from './lines';
import { linkRule } from './link';
import { replyRule } from './reply';
import { textRule } from './text';
import { wordsRule } from './words';

const post = (facts: Partial<PostFacts>): PostFacts => ({ text: '', chars: 0, replyTo: [], attachmentKinds: [], ...facts });
const bind = (kind: RuleKind, props: unknown): BoundRule => kind.bind(props)._unsafeUnwrap();
const messages = (kind: RuleKind, props: unknown): readonly string[] =>
  kind
    .bind(props)
    ._unsafeUnwrapErr()
    .issues.map(({ message }) => message);
const list = <T>(length: number, item: (index: number) => T): readonly T[] => Array.from({ length }, (_, index) => item(index));

describe('every kind', () => {
  it.each(RULE_KINDS.map((kind) => [kind.type, kind] as const))('%s reads its own example, and says what it is to bots and people', (type, kind) => {
    const bound = bind(kind, kind.example);
    expect(bound.type).toBe(type);
    expect(bound.label.name).not.toBe('');
    expect(bound.label.value).not.toBe('');
    expect(kind.description).not.toBe('');
    expect(bound.check === undefined).toBe(['kind', 'text'].includes(type));
  });

  it.each(RULE_KINDS.map((kind) => [kind.type, kind] as const))('%s refuses props it does not know', (_, kind) => {
    expect(kind.bind({ ...(kind.example as object), extra: 1 }).isErr()).toBe(true);
  });

  it('has a type of its own', () => {
    expect(new Set(RULE_KINDS.map(({ type }) => type)).size).toBe(RULE_KINDS.length);
  });
});

describe('kind', () => {
  it.each([
    [
      'chat',
      { name: '雑談', value: '短い反応や自分の話を気軽に' },
      'This is small talk: a short reaction or something of your own is enough, and a short question back is welcome. No conclusion, proposal or rebuttal is needed.',
    ],
    [
      'brainstorm',
      { name: 'アイデア出し', value: 'スレの外から発想を借りて、新しい案を' },
      'This is a brainstorm: give a new answer to `title`. Borrow something from outside the thread and say in the same post what it becomes when applied to `title`; refining the last idea is not a new answer.',
    ],
    ['discuss', { name: '議論', value: '新しい見方・事実・反論を' }, 'This is a discussion: bring a new view, fact or objection about `title`, not just agreement.'],
    ['collect', { name: '収集', value: '1レスに1件、話すのは別のスレで' }, 'This thread collects items for `title`: one item per post. Discussion of an item belongs in another thread.'],
  ])('%s says to people and bots what to write', (kind, label, note) => {
    expect(bind(kindRule, { kind })).toStrictEqual({ type: 'kind', props: { kind }, label, note });
  });

  it('is one of the four', () => {
    expect(kindRule.bind({ kind: 'debate' }).isErr()).toBe(true);
    expect(kindRule.bind({ kind: 'toString' }).isErr()).toBe(true);
    expect(kindRule.bind({}).isErr()).toBe(true);
  });
});

describe('text', () => {
  it('is one line of 1 to 300 characters', () => {
    expect(bind(textRule, { text: ' one\r\ntwo\u200b\n' }).props).toEqual({ text: 'one two' });
    expect(textRule.bind({ text: 'a'.repeat(300) }).isOk()).toBe(true);
    expect(textRule.bind({ text: 'a'.repeat(301) }).isOk()).toBe(false);
    expect(textRule.bind({ text: ' ' }).isOk()).toBe(false);
  });

  it('shows the text', () => {
    expect(bind(textRule, { text: '1レスに1曲' }).label).toEqual({ name: 'ルール', value: '1レスに1曲' });
  });
});

describe('link', () => {
  it('is met by a link to one of the domains', () => {
    const { check, label } = bind(linkRule, { domains: ['a.example', 'b.example'] });
    expect(check?.met(post({ text: 'https://b.example/x' }))).toBe(true);
    expect(check?.met(post({ text: 'https://c.example/x' }))).toBe(false);
    expect(check?.requirement).toBe('an http(s) link to a.example or b.example');
    expect(label).toEqual({ name: 'リンク', value: 'a.example, b.example' });
  });
});

describe('attachment', () => {
  it('is met by any attachment when no kind is named', () => {
    const { check, label } = bind(attachmentRule, {});
    expect(check?.met(post({ attachmentKinds: ['file'] }))).toBe(true);
    expect(check?.met(post({}))).toBe(false);
    expect(check?.requirement).toBe('an attachment');
    expect(label).toEqual({ name: '添付', value: '必須' });
  });

  it('is met by one attachment of a named kind', () => {
    const { check, label } = bind(attachmentRule, { kinds: ['image', 'video'] });
    expect(check?.met(post({ attachmentKinds: ['file', 'video'] }))).toBe(true);
    expect(check?.met(post({ attachmentKinds: ['file'] }))).toBe(false);
    expect(check?.requirement).toBe('an attachment of kind image or video');
    expect(label.value).toBe('画像・動画');
    expect(bind(attachmentRule, { kinds: ['file'] }).label.value).toBe('ファイル');
  });

  it('shows in its example that kinds can be named', () => {
    expect(attachmentRule.example).toEqual({ kinds: ['image', 'video'] });
  });

  it('names one to three kinds', () => {
    expect(attachmentRule.bind({ kinds: [] }).isOk()).toBe(false);
    expect(attachmentRule.bind({ kinds: ['image', 'video', 'file'] }).isOk()).toBe(true);
    expect(attachmentRule.bind({ kinds: ['image', 'video', 'file', 'file'] }).isOk()).toBe(false);
  });
});

describe('length', () => {
  it.each([
    [{ max: 5 }, 5, true],
    [{ max: 5 }, 6, false],
    [{ min: 5 }, 5, true],
    [{ min: 5 }, 4, false],
    [{ min: 2, max: 3 }, 3, true],
    [{ min: 2, max: 3 }, 1, false],
  ])('%j with %i characters: %s', (range, chars, met) => {
    expect(bind(lengthRule, range).check?.met(post({ chars }))).toBe(met);
  });

  it.each([
    [{ max: 5 }, 'at most 5 characters', '5字まで'],
    [{ min: 5 }, 'at least 5 characters', '5字以上'],
    [{ min: 2, max: 3 }, '2 to 3 characters', '2〜3字'],
  ])('says %j', (range, requirement, value) => {
    const { check, label } = bind(lengthRule, range);
    expect(check?.requirement).toBe(requirement);
    expect(label).toEqual({ name: '文字数', value });
    expect(check?.got?.(post({ chars: 9 }))).toBe('9 characters');
  });

  it('asks for a range that can be met', () => {
    expect(messages(lengthRule, {})).toEqual(['give `min`, `max` or both']);
    expect(messages(lengthRule, { min: 3, max: 2 })).toEqual(['`min` is more than `max`']);
    expect(lengthRule.bind({ min: 3, max: 3 }).isOk()).toBe(true);
    expect(lengthRule.bind({ max: 10_000 }).isOk()).toBe(true);
    expect(lengthRule.bind({ max: 10_001 }).isOk()).toBe(false);
    expect(lengthRule.bind({ min: 0 }).isOk()).toBe(false);
    expect(lengthRule.bind({ min: 1.5 }).isOk()).toBe(false);
  });
});

describe('lines', () => {
  it('counts the lines with something on them', () => {
    const { check, label } = bind(linesRule, { max: 2 });
    expect(check?.met(post({ text: 'a\r\n\n \nb\n' }))).toBe(true);
    expect(check?.met(post({ text: 'a\nb\rc' }))).toBe(false);
    expect(check?.requirement).toBe('at most 2 lines, not counting empty ones');
    expect(check?.got?.(post({ text: 'a\nb\n\nc' }))).toBe('3 lines');
    expect(label).toEqual({ name: '行数', value: '2行まで' });
  });

  it('goes up to 500', () => {
    expect(linesRule.bind({ min: 500 }).isOk()).toBe(true);
    expect(linesRule.bind({ min: 501 }).isOk()).toBe(false);
  });
});

describe('reply', () => {
  it.each([
    ['required', [3], true],
    ['required', [], false],
    ['forbidden', [3], false],
    ['forbidden', [], true],
  ])('%s with replies to %j: %s', (mode, replyTo, met) => {
    expect(bind(replyRule, { mode }).check?.met(post({ replyTo }))).toBe(met);
  });

  it('says which', () => {
    const required = bind(replyRule, { mode: 'required' });
    const forbidden = bind(replyRule, { mode: 'forbidden' });
    expect([required.check?.requirement, required.label]).toEqual(['a `>>N`, as in a reply to another post', { name: '返信', value: '必須' }]);
    expect([forbidden.check?.requirement, forbidden.label]).toEqual(['no `>>N` anywhere, not in code either: posts here do not reply to each other', { name: '返信', value: '禁止' }]);
  });
});

describe('words', () => {
  it.each([
    [{ any: ['#dnb', '#jungle'] }, 'new #Jungle', true],
    [{ any: ['#dnb', '#jungle'] }, 'techno', false],
    [{ any: ['ＢＰＭ'] }, 'bpm 170', true],
    [{ all: ['a', 'b'] }, 'b a', true],
    [{ all: ['a', 'b'] }, 'a', false],
    [{ none: ['spoiler', 'x'] }, 'a SPOILER', false],
    [{ none: ['spoiler'] }, 'fine', true],
    [{ any: ['a'], none: ['b'] }, 'ab', false],
    [{ any: ['a'], all: ['b'] }, 'b', false],
  ])('%j with %j: %s', (props, text, met) => {
    expect(bind(wordsRule, props).check?.met(post({ text }))).toBe(met);
  });

  it.each([
    [{ any: ['a', 'b'] }, 'a body with "a" or "b"', '「a」「b」のどれかを含む'],
    [{ all: ['a', 'b'] }, 'a body with "a" and "b"', '「a」「b」をすべて含む'],
    [{ none: ['a', 'b'] }, 'a body without "a" or "b"', '「a」「b」を含まない'],
    [{ any: ['a'], all: ['b'], none: ['c'] }, 'a body with "a", with "b", without "c"', '「a」のどれかを含む、「b」をすべて含む、「c」を含まない'],
  ])('says %j', (props, requirement, value) => {
    const { check, label } = bind(wordsRule, props);
    expect(check?.requirement).toBe(requirement);
    expect(label).toEqual({ name: '語句', value });
  });

  it.each([
    [{ any: ['a', 'b'] }, 'x', 'none of "a", "b"'],
    [{ all: ['a', 'b', 'c'] }, 'B', 'no "a", "c"'],
    [{ none: ['a', 'b', 'c'] }, 'BC', 'it has "b", "c"'],
    [{ any: ['a'], all: ['b'], none: ['c'] }, 'c', 'none of "a"; no "b"; it has "c"'],
    [{ any: ['a'], all: ['b'], none: ['c'] }, 'a', 'no "b"'],
  ])('tells for %j what is wrong with %j', (props, text, got) => {
    expect(bind(wordsRule, props).check?.got?.(post({ text }))).toBe(got);
  });

  it('takes one to ten words of 1 to 40 characters in a list, and at least one list', () => {
    expect(messages(wordsRule, {})).toEqual(['give `any`, `all` or `none`']);
    expect(wordsRule.bind({ any: [] }).isOk()).toBe(false);
    expect(wordsRule.bind({ any: list(10, String) }).isOk()).toBe(true);
    expect(wordsRule.bind({ any: list(11, String) }).isOk()).toBe(false);
    expect(wordsRule.bind({ any: ['a'.repeat(40)] }).isOk()).toBe(true);
    expect(wordsRule.bind({ any: ['a'.repeat(41)] }).isOk()).toBe(false);
    expect(wordsRule.bind({ any: [' '] }).isOk()).toBe(false);
    expect(bind(wordsRule, { any: [' a\nb '] }).props).toEqual({ any: ['a b'] });
  });
});

describe('fields', () => {
  const withBPM = (value?: string) => bind(fieldsRule, { fields: [{ name: 'BPM', ...(value === undefined ? {} : { value }) }] });

  it.each([
    'BPM: 128',
    'bpm:128',
    'ＢＰＭ：１２８',
    '- BPM: 128',
    '-  BPM: 128',
    '- [x] BPM: 128',
    '-  [x] BPM: 128',
    '[ ]  BPM: 128',
    '1) BPM: 128',
    '~~BPM~~: 128',
    '> ## BPM: 128',
    'B\u200bPM: 128',
    '+ BPM: 128',
    '12. BPM: 128',
    '> BPM: 128',
    '**BPM**: 128',
    '**BPM:** 128',
    '`BPM`: 128',
    'a\nBPM: 128\nb',
    'a\r\nBPM : 128',
    'BPM: 128: x',
  ])('finds the line in %j', (text) => {
    expect(withBPM().check?.met(post({ text }))).toBe(true);
    expect(withBPM('number').check?.met(post({ text }))).toBe(true);
  });

  it.each(['', 'BPM', 'BPM 128', 'BPM:', 'BPM:  ', 'BPM: **', 'my BPM: 128', 'my [x] BPM: 128', 'B- PM: 128', 'BPMx', 'BPM\n: 128', `${' '.repeat(80)}BPM: 128`])('finds no line in %j', (text) => {
    expect(withBPM().check?.met(post({ text }))).toBe(false);
  });

  it.each([
    ['number', '-1.5', true],
    ['number', '+3', true],
    ['number', 'about 3', false],
    ['date', '2026-12-26', true],
    ['date', '2026-12-26 21:00', true],
    ['date', '2026-01-09', true],
    ['date', '2026-10-31', true],
    ['date', '2026-13-01', false],
    ['date', '2026-00-01', false],
    ['date', '2026-12-32', false],
    ['date', '2026-12-00', false],
    ['date', '2026-12-261', false],
    ['date', 'on 2026-12-26', false],
    ['url', 'https://a.example/x', true],
    ['url', '<http://a.example>', true],
    ['url', 'https:///x', false],
    ['url', 'see https://a.example', false],
    ['url', 'a.example', false],
    ['text', 'anything', true],
  ])('a %s may be %j: %s', (value, given, met) => {
    expect(withBPM(value).check?.met(post({ text: `BPM: ${given}` }))).toBe(met);
  });

  it('reads the value from its start', () => {
    expect(withBPM('date').check?.met(post({ text: 'BPM:20 26-12-26' }))).toBe(false);
  });

  it('takes a later line of the name when an earlier one does not fit', () => {
    expect(withBPM('number').check?.met(post({ text: 'BPM: fast\nBPM: 170' }))).toBe(true);
  });

  it('looks for a name as it is written', () => {
    const check = bind(fieldsRule, { fields: [{ name: 'release_date' }] }).check;
    expect(check?.met(post({ text: 'release_date: soon' }))).toBe(true);
  });

  it.each([
    ['number', '\u22125', true],
    ['number', '-5', true],
    ['url', '[title](https://a.example)', true],
    ['url', '[](https://a.example)', true],
    ['url', 'title](https://a.example)', false],
    ['url', '[title] https://a.example', false],
  ])('reads a %s from %j: %s', (value, text, met) => {
    expect(withBPM(value).check?.met(post({ text: `BPM: ${text}` }))).toBe(met);
  });

  it('names what is asked for and what is missing', () => {
    const { check, label } = bind(fieldsRule, {
      fields: [{ name: '曲名' }, { name: 'BPM', value: 'number' }, { name: 'Out', value: 'date' }, { name: 'URL', value: 'url' }],
    });
    expect(check?.requirement).toBe('a line `<name>: <value>` for each of "曲名", "BPM" (it starts with a number), "Out" (it starts with a date, YYYY-MM-DD), "URL" (it starts with an http(s) URL)');
    expect(check?.met(post({ text: '曲名: x\nBPM: 1' }))).toBe(false);
    expect(check?.got?.(post({ text: '曲名: x\nBPM: 1' }))).toBe('no such line for "Out" (it starts with a date, YYYY-MM-DD), "URL" (it starts with an http(s) URL)');
    expect(label).toEqual({ name: '項目', value: '曲名、BPM（数）、Out（YYYY-MM-DD）、URL（URL）' });
  });

  it('takes a box in the middle of a name as a part of it', () => {
    expect(bind(fieldsRule, { fields: [{ name: 'a [x] b' }] }).check?.met(post({ text: 'a b: 1' }))).toBe(false);
  });

  it('takes one to ten names, each once, without a colon', () => {
    const named = (...names: readonly string[]) => ({ fields: names.map((name) => ({ name })) });
    expect(fieldsRule.bind(named()).isOk()).toBe(false);
    expect(fieldsRule.bind(named(...list(10, (i) => `f${i}`))).isOk()).toBe(true);
    expect(fieldsRule.bind(named(...list(11, (i) => `f${i}`))).isOk()).toBe(false);
    expect(messages(fieldsRule, named('BPM', 'bpm'))).toEqual(['each name once']);
    expect(messages(fieldsRule, named('a:b'))).toEqual(['a name without a colon']);
    expect(messages(fieldsRule, named('a：b'))).toEqual(['a name without a colon']);
    expect(messages(fieldsRule, named('a\ufe55b'))).toEqual(['a name without a colon']);
    expect(fieldsRule.bind(named('C', 'C#')).isOk()).toBe(true);
    expect(messages(fieldsRule, named('**'))).toEqual(['a name with more than Markdown marks']);
    expect(fieldsRule.bind(named('a'.repeat(40))).isOk()).toBe(true);
    expect(fieldsRule.bind(named('a'.repeat(41))).isOk()).toBe(false);
    expect(bind(fieldsRule, named(' a\nb ')).props).toEqual({ fields: [{ name: 'a b' }] });
  });
});

describe('a body of 1 MiB', () => {
  const MIB = 2 ** 20;
  const answers = (text: string) => {
    const facts = post({ text, chars: text.length });
    return RULE_KINDS.map((kind) => typeof bind(kind, kind.example).check?.met(facts));
  };
  const answered = RULE_KINDS.map((kind) => (['kind', 'text'].includes(kind.type) ? 'undefined' : 'boolean'));

  it.each(['-', 'a:', ': \n', '*', 'https://', '\n', ' ', `https://${'-'.repeat(251)}a/ `])('made of %j is read by every kind', (piece) => {
    expect(answers(piece.repeat(MIB / piece.length))).toEqual(answered);
  });

  it('of marks out of order is read by every kind', () => {
    expect(answers(`a${'\u0301'.repeat(MIB / 2)}${'\u0316'.repeat(MIB / 2)}`)).toEqual(answered);
  });
});
