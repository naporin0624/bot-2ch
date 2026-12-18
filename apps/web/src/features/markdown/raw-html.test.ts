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
        { type: 'text', value: '<script>x</script>' },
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
});
