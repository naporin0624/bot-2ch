import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import type { BlockContent, PhrasingContent, Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { remarkDepthCap, textOf } from './depth-cap';

const quotes = (levels: number, leaf: BlockContent): BlockContent => (levels === 0 ? leaf : { type: 'blockquote', children: [quotes(levels - 1, leaf)] });

describe('textOf', () => {
  it('joins text, inline code and code values and ignores valueless nodes', () => {
    expect(
      textOf({
        type: 'paragraph',
        children: [{ type: 'text', value: 'a' }, { type: 'strong', children: [{ type: 'inlineCode', value: 'b' }] }, { type: 'break' }, { type: 'text', value: 'c' }],
      }),
    ).toBe('abc');
  });

  it('is empty for a node without children or value', () => {
    expect(textOf({ type: 'break' })).toBe('');
  });
});

describe('remarkDepthCap', () => {
  const para = (value: string): BlockContent => ({ type: 'paragraph', children: [{ type: 'text', value }] });

  it('keeps a tree within the cap as it is', () => {
    const tree: Root = { type: 'root', children: [quotes(2, para('hi'))] };
    expect(remarkDepthCap(3)(tree)).toEqual(tree);
  });

  it('turns a block at the cap into a paragraph of its text', () => {
    const tree: Root = { type: 'root', children: [quotes(3, para('deep'))] };
    expect(remarkDepthCap(2)(tree)).toEqual({ type: 'root', children: [quotes(1, para('deep'))] });
  });

  it('turns phrasing at the cap into text', () => {
    const tree: Root = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'emphasis', children: [{ type: 'strong', children: [{ type: 'text', value: 'x' }] }] }] }] };
    expect(remarkDepthCap(2)(tree)).toEqual({ type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'x' }] }] });
  });

  it.each<[string, PhrasingContent]>([
    ['emphasis', { type: 'emphasis', children: [{ type: 'text', value: 'x' }] }],
    ['strong', { type: 'strong', children: [{ type: 'text', value: 'x' }] }],
    ['delete', { type: 'delete', children: [{ type: 'text', value: 'x' }] }],
    ['link', { type: 'link', url: '/', children: [{ type: 'text', value: 'x' }] }],
    ['linkReference', { type: 'linkReference', identifier: 'r', referenceType: 'full', children: [{ type: 'text', value: 'x' }] }],
  ])('turns %s at the cap into text', (_name, node) => {
    const tree: Root = { type: 'root', children: [{ type: 'paragraph', children: [node] }] };
    expect(remarkDepthCap(2)(tree)).toEqual({ type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'x' }] }] });
  });

  it('keeps a list item at the cap an item with one paragraph', () => {
    const tree: Root = {
      type: 'root',
      children: [{ type: 'list', children: [{ type: 'listItem', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'a' }] }, para('b')] }] }],
    };
    expect(remarkDepthCap(2)(tree)).toEqual({ type: 'root', children: [{ type: 'list', children: [{ type: 'listItem', children: [para('ab')] }] }] });
  });

  it('leaves leaves alone even past the cap', () => {
    const tree: Root = { type: 'root', children: [{ type: 'thematicBreak' }, { type: 'code', value: 'x' }] };
    expect(remarkDepthCap(1)(tree)).toEqual(tree);
  });

  it('uses MAX_RENDER_DEPTH by default', () => {
    const within: Root = { type: 'root', children: [quotes(MAX_RENDER_DEPTH - 2, para('ok'))] };
    expect(remarkDepthCap()(within)).toEqual(within);
    const past: Root = { type: 'root', children: [quotes(MAX_RENDER_DEPTH, para('ok'))] };
    expect(remarkDepthCap()(past)).toEqual({ type: 'root', children: [quotes(MAX_RENDER_DEPTH - 1, para('ok'))] });
  });
});
