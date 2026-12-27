import { describe, expect, it } from 'vitest';
import { asksForAttachments, parseThreadRules, readStoredRules, toStoredRules } from './rules';

const TEXT = { type: 'text', props: { text: 'one track per post' } };
const KIND = { type: 'kind', props: { kind: 'chat' } };
const LINK = { type: 'link', props: { domains: ['music.example'] } };
const FILE = { type: 'attachment', props: { kinds: ['file'] } };
const SHORT = { type: 'length', props: { max: 400 } };
const ANY = { type: 'any', rules: [LINK, FILE] };
const otherAny = (index: number) => ({ type: 'any', rules: [LINK, { type: 'length', props: { max: index + 1 } }] });

const issuesOf = (given: unknown) => parseThreadRules(given)._unsafeUnwrapErr().issues;

describe('parseThreadRules', () => {
  it('keeps rules as they were written, tidied up', () => {
    expect(parseThreadRules([TEXT, ANY, SHORT])._unsafeUnwrap()).toEqual([TEXT, ANY, SHORT]);
    expect(parseThreadRules([{ type: 'link', props: { domains: [' Music.EXAMPLE '] } }])._unsafeUnwrap()).toEqual([LINK]);
    expect(parseThreadRules([])._unsafeUnwrap()).toEqual([]);
  });

  it.each([
    ['no list', {}, 'rules', 'a list of at most 8 rules'],
    ['a rule that is no object', ['link'], 'rules.0', 'a rule is an object with a `type`'],
    ['a rule that is a list', [[]], 'rules.0', 'a rule is an object with a `type`'],
    ['a rule that is null', [null], 'rules.0', 'a rule is an object with a `type`'],
    ['an unknown type', [TEXT, { type: 'regex', props: {} }], 'rules.1.type', 'one of kind, text, link, attachment, length, lines, reply, words, fields, any; see get_rule_catalog'],
    ['a key of its own', [{ ...LINK, not: true }], 'rules.0.not', 'not a part of a rule: give `type` and `props`'],
    ['a type twice', [SHORT, LINK, SHORT], 'rules.2.type', '`length` is there already: put it in one rule'],
    ['an any with props', [{ ...ANY, props: {} }], 'rules.0.props', 'not a part of a rule: give `type` and `rules`'],
    ['an any without rules', [{ type: 'any' }], 'rules.0.rules', '2 to 5 rules, of which one is enough'],
    ['an any of one', [{ type: 'any', rules: [LINK] }], 'rules.0.rules', '2 to 5 rules, of which one is enough'],
    ['an any of six', [{ type: 'any', rules: [LINK, FILE, SHORT, LINK, FILE, SHORT] }], 'rules.0.rules', '2 to 5 rules, of which one is enough'],
    ['a text in an any', [{ type: 'any', rules: [LINK, TEXT] }], 'rules.0.rules.1.type', '`text` is not checked, so it cannot be in `any`'],
    ['a kind in an any', [{ type: 'any', rules: [LINK, KIND] }], 'rules.0.rules.1.type', '`kind` is not checked, so it cannot be in `any`'],
    ['two kinds', [KIND, { type: 'kind', props: { kind: 'discuss' } }], 'rules.1.type', '`kind` is there already: put it in one rule'],
    ['a type twice in an any', [{ type: 'any', rules: [LINK, LINK] }], 'rules.0.rules.1.type', '`link` is there already: put it in one rule'],
  ])('refuses %s', (_, given, path, message) => {
    expect(issuesOf(given)).toEqual([{ path, message }]);
  });

  it('takes a rule without props as one with none', () => {
    expect(parseThreadRules([{ type: 'attachment' }])._unsafeUnwrap()).toEqual([{ type: 'attachment', props: {} }]);
    expect(issuesOf([{ type: 'words' }])).toEqual([{ path: 'rules.0.props', message: 'give `any`, `all` or `none`' }]);
    expect(issuesOf([{ type: 'attachment', props: null }]).map(({ path }) => path)).toEqual(['rules.0.props']);
  });

  it('takes at most 4,000 characters of JSON', () => {
    const words = Array.from({ length: 10 }, (_, index) => `${index}${'w'.repeat(39)}`);
    const anys = Array.from({ length: 7 }, (_, index) => ({
      type: 'any',
      rules: [
        { type: 'words', props: { any: words } },
        { type: 'length', props: { max: index + 1 } },
      ],
    }));
    const withText = (length: number) => [...anys, { type: 'text', props: { text: 'a'.repeat(length) } }];
    const room = 4001 - JSON.stringify(withText(1)).length;
    expect(parseThreadRules(withText(room)).isOk()).toBe(true);
    expect(issuesOf(withText(room + 1))).toEqual([{ path: 'rules', message: 'at most 4000 characters as JSON, all rules together' }]);
  });

  it('refuses the same any twice', () => {
    expect(issuesOf([ANY, SHORT, ANY])).toEqual([{ path: 'rules.2', message: 'the same `any` is there already' }]);
  });

  it('refuses an any in an any', () => {
    expect(issuesOf([{ type: 'any', rules: [LINK, ANY] }]).map(({ path }) => path)).toEqual(['rules.0.rules.1.type']);
  });

  it('says every place that is wrong at once', () => {
    const paths = issuesOf([{ type: 'length', props: { max: 0 } }, { type: 'any', rules: [{ type: 'link', props: { domains: ['x'] } }, FILE] }, { type: 'reply' }]).map(({ path }) => path);
    expect(paths).toEqual(['rules.0.props.max', 'rules.1.rules.0.props.domains.0', 'rules.2.props.mode']);
  });

  it('takes a type beside an any that has it, and more than one any', () => {
    expect(parseThreadRules([LINK, ANY, otherAny(1)]).isOk()).toBe(true);
  });

  it('takes eight rules and any of two to five', () => {
    expect(parseThreadRules(Array.from({ length: 8 }, (_, i) => otherAny(i))).isOk()).toBe(true);
    expect(parseThreadRules(Array.from({ length: 9 }, (_, i) => otherAny(i))).isOk()).toBe(false);
    const five = [LINK, FILE, SHORT, { type: 'lines', props: { max: 1 } }, { type: 'reply', props: { mode: 'required' } }];
    expect(parseThreadRules([{ type: 'any', rules: five }]).isOk()).toBe(true);
  });
});

describe('stored rules', () => {
  it('come back as they were kept', () => {
    const rules = parseThreadRules([KIND, TEXT, ANY])._unsafeUnwrap();
    expect(readStoredRules(toStoredRules(rules) ?? '')).toEqual(rules);
    expect(toStoredRules([])).toBeUndefined();
  });

  it('leave out one that cannot be read any more', () => {
    expect(readStoredRules(JSON.stringify([{ type: 'gone', props: {} }, LINK]))).toEqual([LINK]);
  });

  it('leave out a whole any when one of its rules cannot be read, as the rest would ask for more', () => {
    expect(readStoredRules(JSON.stringify([{ type: 'any', rules: [LINK, FILE, { type: 'gone', props: {} }] }, SHORT]))).toEqual([SHORT]);
  });

  it.each(['', '{', '{}', 'null', '"x"'])('are none in %j', (json) => {
    expect(readStoredRules(json)).toEqual([]);
  });
});

describe('asksForAttachments', () => {
  it.each([
    [[], false],
    [[LINK, TEXT], false],
    [[LINK, FILE], true],
    [[ANY], true],
    [[{ type: 'any', rules: [LINK, SHORT] }], false],
  ])('%j: %s', (given, asks) => {
    expect(asksForAttachments(parseThreadRules(given)._unsafeUnwrap())).toBe(asks);
  });
});
