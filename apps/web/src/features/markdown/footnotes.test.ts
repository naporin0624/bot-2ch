import type { Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { remarkFootnotesAsText } from './footnotes';

describe('remarkFootnotesAsText (a BBS post has no footnotes: they read as the source)', () => {
  it('turns references into [^label] text and definitions into a [^label]: paragraph', () => {
    const tree: Root = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'see' },
            { type: 'footnoteReference', identifier: 'a', label: 'A' },
          ],
        },
        {
          type: 'footnoteDefinition',
          identifier: 'a',
          label: 'A',
          children: [
            {
              type: 'paragraph',
              children: [
                { type: 'text', value: 'note ' },
                { type: 'strong', children: [{ type: 'text', value: 'x' }] },
              ],
            },
          ],
        },
        { type: 'blockquote', children: [{ type: 'paragraph', children: [{ type: 'footnoteReference', identifier: 'b' }] }] },
        { type: 'footnoteDefinition', identifier: 'b', children: [] },
      ],
    };
    expect(remarkFootnotesAsText()(tree)).toEqual({
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'see' },
            { type: 'text', value: '[^A]' },
          ],
        },
        { type: 'paragraph', children: [{ type: 'text', value: '[^A]: note x' }] },
        { type: 'blockquote', children: [{ type: 'paragraph', children: [{ type: 'text', value: '[^b]' }] }] },
        { type: 'paragraph', children: [{ type: 'text', value: '[^b]: ' }] },
      ],
    });
  });
});
