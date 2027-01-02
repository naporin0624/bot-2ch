import type { BlockContent, Code, DefinitionContent, FootnoteDefinition, Link, Paragraph, PhrasingContent, Root, RootContent } from 'mdast';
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
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: '[^A]: ' },
            { type: 'text', value: 'note ' },
            { type: 'strong', children: [{ type: 'text', value: 'x' }] },
          ],
        },
        { type: 'blockquote', children: [{ type: 'paragraph', children: [{ type: 'text', value: '[^b]' }] }] },
        { type: 'paragraph', children: [{ type: 'text', value: '[^b]: ' }] },
      ],
    });
  });

  const text = (value: string) => ({ type: 'text', value }) as const;
  const paragraph = (...children: readonly PhrasingContent[]): Paragraph => ({ type: 'paragraph', children: [...children] });
  const note = (identifier: string, ...children: readonly (BlockContent | DefinitionContent)[]): FootnoteDefinition => ({ type: 'footnoteDefinition', identifier, children: [...children] });
  const shown = (...children: readonly RootContent[]) => remarkFootnotesAsText()({ type: 'root', children: [...children] }).children;

  it('keeps the links of a definition', () => {
    const link = { type: 'link', url: 'https://example.com/a', children: [text('the docs')] } as const satisfies Link;
    expect(shown(note('1', paragraph(link, text(' and more'))))).toEqual([paragraph(text('[^1]: '), link, text(' and more'))]);
  });

  it('puts the later blocks of a definition after its first line, in the place it stood', () => {
    const code: Code = { type: 'code', value: 'x' };
    expect(shown(paragraph(text('a')), note('1', paragraph(text('b')), code), paragraph(text('c')))).toEqual([paragraph(text('a')), paragraph(text('[^1]: '), text('b')), code, paragraph(text('c'))]);
  });

  it('gives a definition that starts with another block a line of its own for the label', () => {
    const code: Code = { type: 'code', value: 'x' };
    expect(shown(note('1', code))).toEqual([paragraph(text('[^1]: ')), code]);
  });

  it('shows a definition inside a definition with both labels', () => {
    expect(shown(note('1', note('2', paragraph(text('a')))))).toEqual([paragraph(text('[^1]: '), text('[^2]: '), text('a'))]);
  });
});
