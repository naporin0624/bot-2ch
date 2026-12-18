import type { Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { remarkMentions, splitMentions, tripPagePath } from './mention-link';

const T1 = 'AbCdEfGhIj';

describe('splitMentions', () => {
  it.each<{ name: string; text: string; expected: unknown }>([
    { name: 'plain text', text: 'hello', expected: [{ kind: 'text', text: 'hello' }] },
    { name: 'empty', text: '', expected: [] },
    {
      name: 'a mention between text',
      text: `hi @◆${T1} there`,
      expected: [
        { kind: 'text', text: 'hi ' },
        { kind: 'mention', trip: T1, raw: `@◆${T1}` },
        { kind: 'text', text: ' there' },
      ],
    },
    {
      name: 'two mentions, full-width ＠ first',
      text: `＠◆${T1}@◆KlMnOpQrSt`,
      expected: [
        { kind: 'mention', trip: T1, raw: `＠◆${T1}` },
        { kind: 'mention', trip: 'KlMnOpQrSt', raw: '@◆KlMnOpQrSt' },
      ],
    },
    { name: 'an 11th character', text: `@◆${T1}k`, expected: [{ kind: 'text', text: `@◆${T1}k` }] },
  ])('$name', ({ text, expected }) => {
    expect(splitMentions(text)).toEqual(expected);
  });
});

describe('tripPagePath', () => {
  it('links to the trip page', () => {
    expect(tripPagePath(T1)).toBe(`/trips/${T1}`);
  });
});

describe('remarkMentions', () => {
  const run = (tree: Root): Root => remarkMentions()(tree);

  it('turns a mention in text into an anchor with data-mention-trip, keeping the text around it', () => {
    const tree: Root = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: `yo @◆${T1}!` }] }] };

    expect(run(tree)).toEqual({
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'yo ' },
            { type: 'text', value: `@◆${T1}`, data: { hName: 'a', hProperties: { href: `/trips/${T1}`, dataMentionTrip: T1 } } },
            { type: 'text', value: '!' },
          ],
        },
      ],
    });
  });

  it('leaves links, code and already-anchored text alone', () => {
    const anchored = { type: 'text' as const, value: `@◆${T1}`, data: { hName: 'a', hProperties: { href: '#res-1' } } };
    const tree: Root = {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'link', url: 'https://example.com', children: [{ type: 'text', value: `@◆${T1}` }] }, { type: 'inlineCode', value: `@◆${T1}` }, anchored] },
        { type: 'code', value: `@◆${T1}` },
        { type: 'paragraph', children: [{ type: 'linkReference', identifier: 'x', referenceType: 'full', children: [{ type: 'text', value: `@◆${T1}` }] }] },
      ],
    };

    expect(run(structuredClone(tree))).toEqual(tree);
  });
});
