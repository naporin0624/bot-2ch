import type { ThemedTokenWithVariants } from '@shikijs/types';
import type { Element, ElementContent, Root } from 'hast';
import { describe, expect, it, vi } from 'vitest';
import { MAX_BLOCK_CHARS, MAX_POST_CHARS } from './budget';
import type { CodeHighlighter } from './highlighter';
import type { Language } from './languages';
import { rehypeHighlightCode } from './rehype-highlight';

const text = (value: string): ElementContent => ({ type: 'text', value });
const code = (className: readonly string[] | undefined, children: ElementContent[]): Element => ({
  type: 'element',
  tagName: 'code',
  properties: className === undefined ? {} : { className: [...className] },
  children,
});
const pre = (child: Element): Element => ({ type: 'element', tagName: 'pre', properties: {}, children: [child] });
const root = (...children: Element[]): Root => ({ type: 'root', children });

const RED: ThemedTokenWithVariants['variants'] = { light: { color: '#d73a49' }, dark: { color: '#f97583' } };
/** One red token per line, so the result shows what was highlighted. */
const fakeHighlighter = (): CodeHighlighter & { readonly highlight: ReturnType<typeof vi.fn<CodeHighlighter['highlight']>> } => ({
  highlight: vi.fn<CodeHighlighter['highlight']>((source: string, _language: Language) => source.split('\n').map((line) => (line === '' ? [] : [{ content: line, offset: 0, variants: RED }]))),
});
const RED_STYLE = '--shiki-light:#d73a49;--shiki-dark:#f97583';
const redSpan = (value: string): ElementContent => ({ type: 'element', tagName: 'span', properties: { className: ['tok'], style: RED_STYLE }, children: [text(value)] });

const run = (tree: Root, highlighter: CodeHighlighter = fakeHighlighter()): Root => rehypeHighlightCode({ highlighter, tokenClass: 'tok', charsLeft: MAX_POST_CHARS })(tree);

describe('rehypeHighlightCode', () => {
  it('does not change the tree it was given', () => {
    const tree = root(pre(code(['language-py'], [text('a')])));
    const before = structuredClone(tree);
    run(tree);
    expect(tree).toEqual(before);
  });

  it('replaces the children of a fenced block with a known language, keeping its properties', () => {
    const highlighter = fakeHighlighter();
    const tree = run(root(pre(code(['language-py'], [text('a\n')]))), highlighter);
    expect(tree).toEqual(root(pre(code(['language-py'], [redSpan('a'), text('\n')]))));
    expect(highlighter.highlight).toHaveBeenCalledWith('a\n', 'python');
  });

  it.each([
    ['an unknown language', pre(code(['language-cobol'], [text('a')]))],
    ['no language', pre(code(undefined, [text('a')]))],
    ['a code element at the root', code(['language-js'], [text('a')])],
    ['inline code (no pre)', { type: 'element', tagName: 'p', properties: {}, children: [code(['language-js'], [text('a')])] } satisfies Element],
    ['a code element with an element child', pre(code(['language-js'], [text('a'), { type: 'element', tagName: 'span', properties: {}, children: [text('b')] }]))],
    [
      'a pre whose child is not code',
      { type: 'element', tagName: 'pre', properties: {}, children: [{ type: 'element', tagName: 'span', properties: { className: ['language-js'] }, children: [text('a')] }] } satisfies Element,
    ],
  ])('leaves %s alone', (_name, element) => {
    const highlighter = fakeHighlighter();
    const tree = root(element);
    const before = structuredClone(tree);
    expect(run(tree, highlighter)).toEqual(before);
    expect(highlighter.highlight).not.toHaveBeenCalled();
  });

  it('leaves a block plain when the highlighter gives nothing', () => {
    expect(run(root(pre(code(['language-js'], [text('a')]))), { highlight: () => undefined })).toEqual(root(pre(code(['language-js'], [text('a')]))));
  });

  it('joins split text children into one source', () => {
    const highlighter = fakeHighlighter();
    run(root(pre(code(['language-js'], [text('a'), text('b')]))), highlighter);
    expect(highlighter.highlight).toHaveBeenCalledWith('ab', 'javascript');
  });

  it('shares one post budget across the blocks of a tree, and starts again for the next tree', () => {
    const block = `${'x'.repeat(399)}\n`.repeat(10);
    expect(block).toHaveLength(MAX_BLOCK_CHARS);
    const tree = () => root(pre(code(['language-js'], [text(block)])), pre(code(['language-js'], [text(block)])), pre(code(['language-js'], [text('y')])), pre(code(['language-cobol'], [text('z')])));
    const highlighter = fakeHighlighter();
    const transform = rehypeHighlightCode({ highlighter, tokenClass: 'tok', charsLeft: MAX_POST_CHARS });
    transform(tree());
    expect(highlighter.highlight.mock.calls.map(([source]) => source.length)).toEqual([MAX_BLOCK_CHARS, MAX_BLOCK_CHARS]);
    transform(tree());
    expect(highlighter.highlight).toHaveBeenCalledTimes(4);
  });

  it('does not spend the budget on a block over its own cap', () => {
    const highlighter = fakeHighlighter();
    run(root(pre(code(['language-js'], [text('x'.repeat(MAX_BLOCK_CHARS + 1))])), pre(code(['language-js'], [text('y')]))), highlighter);
    expect(highlighter.highlight.mock.calls).toEqual([['y', 'javascript']]);
  });

  it('starts from the allowance it is given', () => {
    const highlighter = fakeHighlighter();
    rehypeHighlightCode({ highlighter, tokenClass: 'tok', charsLeft: 3 })(
      root(pre(code(['language-js'], [text('abcd')])), pre(code(['language-js'], [text('abc')])), pre(code(['language-js'], [text('d')]))),
    );
    expect(highlighter.highlight.mock.calls).toEqual([['abc', 'javascript']]);
  });
});
