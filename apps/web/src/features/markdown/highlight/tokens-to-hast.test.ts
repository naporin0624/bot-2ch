import type { ThemedTokenWithVariants } from '@shikijs/types';
import { describe, expect, it } from 'vitest';
import { tokensToHast } from './tokens-to-hast';

const token = (content: string, light: string | undefined, dark: string | undefined): ThemedTokenWithVariants => ({
  content,
  offset: 0,
  variants: { light: { color: light, fontStyle: 1 }, dark: { color: dark, bgColor: '#ff0000' } },
});

const span = (value: string, style: string) => ({ type: 'element', tagName: 'span', properties: { className: ['tok'], style }, children: [{ type: 'text', value }] });

describe('tokensToHast', () => {
  it('turns each token into a span with the two colour variables, lines joined by newlines', () => {
    const lines = [[token('const', '#D73A49', '#F97583'), token(' a', '#24292e', '#e1e4e8')], [token('x', '#005cc5', '#79b8ff')]];
    expect(tokensToHast(lines, 'tok')).toEqual([
      span('const', '--shiki-light:#d73a49;--shiki-dark:#f97583'),
      span(' a', '--shiki-light:#24292e;--shiki-dark:#e1e4e8'),
      { type: 'text', value: '\n' },
      span('x', '--shiki-light:#005cc5;--shiki-dark:#79b8ff'),
    ]);
  });

  it('applies the contrast overrides per theme', () => {
    expect(tokensToHast([[token('// c', '#6a737d', '#6a737d')]], 'tok')).toEqual([span('// c', '--shiki-light:#6a737d;--shiki-dark:#959da5')]);
  });

  it.each([
    ['only light', '#005cc5', undefined, '--shiki-light:#005cc5'],
    ['only dark', undefined, '#79b8ff', '--shiki-dark:#79b8ff'],
    ['dark not a hex', '#005cc5', 'red;x:y', '--shiki-light:#005cc5'],
  ])('keeps the valid variable when %s', (_name, light, dark, style) => {
    expect(tokensToHast([[token('a', light, dark)]], 'tok')).toEqual([span('a', style)]);
  });

  it('leaves a token without any colour as text', () => {
    expect(tokensToHast([[token('a', undefined, 'nope')]], 'tok')).toEqual([{ type: 'text', value: 'a' }]);
  });

  it('leaves a token without variants as text', () => {
    expect(tokensToHast([[{ content: 'a', offset: 0, variants: {} }]], 'tok')).toEqual([{ type: 'text', value: 'a' }]);
  });

  it('keeps empty lines', () => {
    expect(tokensToHast([[], [], [token('a', '#000000', '#ffffff')]], 'tok')).toEqual([
      { type: 'text', value: '\n' },
      { type: 'text', value: '\n' },
      span('a', '--shiki-light:#000000;--shiki-dark:#ffffff'),
    ]);
  });

  it('gives nothing for no lines', () => {
    expect(tokensToHast([], 'tok')).toEqual([]);
  });
});
