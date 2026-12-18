// @vitest-environment jsdom
import { LINK_REL, MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import type { Attachment, PostNo } from '@bot-2ch/domain/model';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FILE_ID, IMAGE_ID, fileAttachment, imageAttachment } from '../../../server/attachment.fixture';
import { PostMarkdown } from './index';

afterEach(cleanup);

const Anchor = ({ no, children }: { readonly no: PostNo; readonly children: ReactNode }) => (
  <button type="button" data-anchor={no}>
    {children}
  </button>
);
const none: readonly Attachment[] = [];

const view = (markdown: string, attachments: readonly Attachment[] = none) => render(<PostMarkdown markdown={markdown} attachments={attachments} anchor={Anchor} />).container;

describe('PostMarkdown', () => {
  it('renders GFM', () => {
    const root = view('**bold** ~~gone~~\n\n| a |\n| - |\n| 1 |');
    expect(root.querySelector('strong')?.textContent).toBe('bold');
    expect(root.querySelector('del')?.textContent).toBe('gone');
    expect(root.querySelector('td')?.textContent).toBe('1');
  });

  it('shows raw HTML as text, never as elements', () => {
    const root = view('<script>alert(1)</script> <img src=x onerror=alert(1)> <a href="#res-1" data-reply-no="1">x</a>');
    expect(root.querySelector('script, img, a')).toBeNull();
    expect(root.textContent).toContain('<script>alert(1)</script>');
  });

  it('marks links nofollow ugc noopener noreferrer and drops unsafe schemes', () => {
    const root = view('[ok](https://example.com) [bad](javascript:alert(1)) <https://auto.example>');
    const links = [...root.querySelectorAll('a')];
    expect(links.map((a) => [a.getAttribute('href'), a.getAttribute('rel')])).toEqual([
      ['https://example.com', LINK_REL],
      ['https://auto.example', LINK_REL],
    ]);
    expect(root.textContent).toContain('bad');
  });

  it("renders this post's images lazily with their size, and nothing for other URLs", () => {
    const root = view(`![cat](/files/${IMAGE_ID}) ![file](/files/${FILE_ID}) ![ext](https://evil.example/x.png)`, [imageAttachment, fileAttachment]);
    const images = [...root.querySelectorAll('img')];
    expect(images.map((img) => [img.getAttribute('src'), img.getAttribute('width'), img.getAttribute('height'), img.getAttribute('loading'), img.getAttribute('alt')])).toEqual([
      [`/files/${IMAGE_ID}`, '640', '480', 'lazy', 'cat'],
    ]);
  });

  it("falls back to the attachment's alt text", () => {
    const root = view(`![](/files/${IMAGE_ID})`, [imageAttachment]);
    expect(root.querySelector('img')?.getAttribute('alt')).toBe('a cat');
  });

  it('turns >>N into the anchor component, outside code only', () => {
    const root = view('see >>2 and ＞＞3\n\n`>>4`\n\n```\n>>5\n```');
    expect([...root.querySelectorAll('[data-anchor]')].map((el) => [el.getAttribute('data-anchor'), el.textContent])).toEqual([
      ['2', '>>2'],
      ['3', '＞＞3'],
    ]);
    expect(root.querySelector('code')?.textContent).toBe('>>4');
  });

  it('caps the nesting depth', () => {
    const root = view(`${'>'.repeat(20)} deep`);
    expect(root.querySelectorAll('blockquote').length).toBeLessThan(10);
    expect(root.textContent).toContain('deep');
  });

  it('keeps user ids away from post ids', () => {
    const root = view('[^res-1]\n\n[^res-1]: note');
    expect(root.querySelector('#res-1')).toBeNull();
  });

  it('turns a line-leading >>N into a reply anchor followed by the text, not a nested quote', () => {
    const root = view('>>5\nそれな');
    expect(root.querySelector('blockquote')).toBeNull();
    expect(root.querySelector('[data-anchor]')?.getAttribute('data-anchor')).toBe('5');
    expect(root.querySelector('p')?.textContent).toBe('>>5\nそれな');
  });

  it('keeps >> followed by a space as a nested quote', () => {
    expect(view('>> 引用').querySelectorAll('blockquote')).toHaveLength(2);
  });

  it.each([
    ['>', '>'.repeat(19_000)],
    ['- ', `${'- '.repeat(9_000)}x`],
    ['> ', `${'> '.repeat(9_000)}x`],
    ['emphasis runs', `${'*'.repeat(6000)}x${'*'.repeat(6000)}`],
    ['alternating emphasis', `${'*_'.repeat(4000)}x${'_*'.repeat(4000)}`],
    ['nested links', `${'['.repeat(9000)}x${']()'.repeat(3000)}`],
    ['interleaved emphasis', '*a'.repeat(9000)],
  ])('renders 19 000 characters of nested %j without blowing the stack (and without the fallback)', (_name, markdown) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => view(markdown)).not.toThrow();
    expect(error).not.toHaveBeenCalledWith('[post-markdown]', expect.anything());
    expect(() => renderToString(<PostMarkdown markdown={markdown} attachments={none} anchor={Anchor} />)).not.toThrow();
    error.mockRestore();
  });

  it.each([
    ['a tilde fence longer than the delimiter run', ['~'.repeat(21), '~'.repeat(16), `${'>'.repeat(19_000)} code`, '~'.repeat(21), `${'>'.repeat(19_000)} deep`]],
    ['a fence after the delimiter budget is spent', ['*a'.repeat(300), '~~~', `${'>'.repeat(19_000)} code`, '~~~', `${'>'.repeat(19_000)} deep`]],
    ['a fence in a list item that ends on a dedent', ['- a', '  ~~~', `${'>'.repeat(19_000)} deep`]],
  ])('keeps %s within the nesting cap (no fallback, quotes at most MAX_RENDER_DEPTH deep)', (_name, lines) => {
    const markdown = lines.join('\n');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const root = view(markdown);
    expect(error).not.toHaveBeenCalledWith('[post-markdown]', expect.anything());
    const quotes = [...root.querySelectorAll('blockquote')].map((quote) => {
      let depth = 0;
      for (let node: Element | null = quote; node !== null; node = node.parentElement?.closest('blockquote') ?? null) depth = depth + 1;
      return depth;
    });
    expect(quotes.length).toBeGreaterThan(0);
    expect(Math.max(...quotes)).toBeLessThanOrEqual(MAX_RENDER_DEPTH);
    const html = renderToString(<PostMarkdown markdown={markdown} attachments={none} anchor={Anchor} />);
    expect(html.split('<blockquote').length - 1).toBeLessThanOrEqual(MAX_RENDER_DEPTH);
    expect(html).toContain('deep');
    error.mockRestore();
  });

  it('falls back to the source text when one body fails to render', () => {
    const Broken = () => {
      throw new Error('boom');
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const root = render(<PostMarkdown markdown={'**x** >>1'} attachments={none} anchor={Broken} />).container;
    expect(root.querySelector('strong')).toBeNull();
    expect(root.querySelector('p')?.textContent).toBe('**x** >>1');
    expect(error).toHaveBeenCalledWith('[post-markdown]', expect.any(Error));
    error.mockRestore();
  });

  it('shows footnotes as their source: no sup, no footnote section', () => {
    const root = view('本文[^1]\n\n[^1]: 注');
    expect(root.querySelector('sup, section')).toBeNull();
    expect(root.textContent).toContain('本文[^1]');
    expect(root.textContent).toContain('[^1]: 注');
  });
});
