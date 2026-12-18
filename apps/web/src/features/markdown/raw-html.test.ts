import type { Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { remarkRawHTMLAsText } from './raw-html';

describe('remarkRawHTMLAsText', () => {
  it('turns block and inline html into text and keeps everything else', () => {
    const tree: Root = {
      type: 'root',
      children: [
        { type: 'html', value: '<script>x</script>' },
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'a ' },
            { type: 'html', value: '<br>' },
            { type: 'inlineCode', value: '<b>' },
          ],
        },
        { type: 'thematicBreak' },
      ],
    };
    expect(remarkRawHTMLAsText()(tree)).toEqual({
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'text', value: '<script>x</script>' }] },
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'a ' },
            { type: 'text', value: '<br>' },
            { type: 'inlineCode', value: '<b>' },
          ],
        },
        { type: 'thematicBreak' },
      ],
    });
  });

  it('wraps block html in a paragraph wherever flow content sits, so its line breaks are kept', () => {
    const block = { type: 'html', value: '<div>\nline1\nline2\n</div>' } as const;
    const tree: Root = {
      type: 'root',
      children: [
        { type: 'blockquote', children: [block] },
        { type: 'list', ordered: false, spread: false, children: [{ type: 'listItem', spread: false, children: [block] }] },
        { type: 'footnoteDefinition', identifier: '1', children: [block] },
      ],
    };
    const wrapped = { type: 'paragraph', children: [{ type: 'text', value: block.value }] };
    expect(remarkRawHTMLAsText()(tree)).toEqual({
      type: 'root',
      children: [
        { type: 'blockquote', children: [wrapped] },
        { type: 'list', ordered: false, spread: false, children: [{ type: 'listItem', spread: false, children: [wrapped] }] },
        { type: 'footnoteDefinition', identifier: '1', children: [wrapped] },
      ],
    });
  });
});
