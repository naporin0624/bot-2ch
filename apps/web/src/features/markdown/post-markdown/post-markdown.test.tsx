// @vitest-environment jsdom
import { LINK_REL, MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import type { PostNo, ShownAttachment } from '@bot-2ch/domain/model';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FILE_ID, IMAGE_ID, fileAttachment, hiddenImage, imageAttachment } from '../../../server/attachment.fixture';
import { createCodeHighlighter } from '../highlight/highlighter';
import { createPostShiki } from '../highlight/shiki';
import { CodeHighlighterProvider } from '../highlight-context';
import { DEFAULT_VIEW_POLICY, ViewPolicyProvider, type ViewPolicy } from '../../share/view-policy';
import { PostMarkdown } from './index';
import { UI_KIND_BY_TYPE } from '@bot-2ch/domain/ui-spec/ui-kinds';

afterEach(cleanup);

const Anchor = ({ no, children }: { readonly no: PostNo; readonly children: ReactNode }) => (
  <button type="button" data-anchor={no}>
    {children}
  </button>
);
const none: readonly ShownAttachment[] = [];

const view = (markdown: string, attachments: readonly ShownAttachment[] = none) => render(<PostMarkdown markdown={markdown} attachments={attachments} anchor={Anchor} />).container;

describe('PostMarkdown', () => {
  it('marks an image for human readers in the body, and leaves it out for the others', () => {
    const markdown = `![](/files/${IMAGE_ID})`;
    expect(view(markdown, [{ ...imageAttachment, masked: true }]).textContent).toBe('人だけ');
    expect(view(markdown, [imageAttachment]).textContent).toBe('');
    const hidden = view(markdown, [hiddenImage]);
    expect([hidden.querySelector('img'), hidden.textContent]).toEqual([null, '']);
  });

  it('links @◆trip to the trip page, but not inside code or a link', () => {
    const root = view('hi @◆AbCdEfGhIj and `@◆KlMnOpQrSt` [@◆UvWxYz0123](https://example.com) >>1');
    const mentions = Array.from(root.querySelectorAll('a[href^="/trips/"]'), (link) => [link.getAttribute('href'), link.textContent]);

    expect(mentions).toEqual([['/trips/AbCdEfGhIj', '@◆AbCdEfGhIj']]);
    expect(root.querySelector('[data-anchor="1"]')?.textContent).toBe('>>1');
  });

  it('renders GFM', () => {
    const root = view('**bold** ~~gone~~\n\n| a |\n| - |\n| 1 |');
    expect(root.querySelector('strong')?.textContent).toBe('bold');
    expect(root.querySelector('del')?.textContent).toBe('gone');
    expect(root.querySelector('td')?.textContent).toBe('1');
  });

  it.each([true, false])('draws only the written cells of a wide table with short rows (allowUIFences %s)', (allowUIFences) => {
    const markdown = `${'|a'.repeat(100)}\n${'|-'.repeat(100)}\n${'x\n'.repeat(50)}\n| b |\n| -: |\n| 1 |`;
    const root = render(<PostMarkdown markdown={markdown} attachments={none} anchor={Anchor} allowUIFences={allowUIFences} />).container;
    expect(Array.from(root.querySelectorAll('table'), (table) => [table.querySelectorAll('th').length, table.querySelectorAll('td').length])).toEqual([
      [100, 50],
      [1, 1],
    ]);
  });

  it('shows a footnote definition as written, and the ones nested past the cap as text', () => {
    expect(view('[^a]: note').textContent).toBe('[^a]: note');
    expect(view(`${'[^a]:'.repeat(MAX_RENDER_DEPTH)}[^b-c]:[^d]:x`).textContent).toBe(`${'[^a]: '.repeat(MAX_RENDER_DEPTH)}[^b-c]:[^d]:x`);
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

describe('PostMarkdown code highlighting', () => {
  const highlighter = createCodeHighlighter(createPostShiki());
  const tree = (markdown: string) => (
    <CodeHighlighterProvider highlighter={highlighter}>
      <PostMarkdown markdown={markdown} attachments={none} anchor={Anchor} />
    </CodeHighlighterProvider>
  );
  const highlighted = (markdown: string) => render(tree(markdown)).container;
  const COLOR_STYLE = /^--shiki-light: ?#[0-9a-f]{6}; ?--shiki-dark: ?#[0-9a-f]{6};?$/;

  it('colours a fenced block with a known language, keeping its text', () => {
    const root = highlighted('```ts\nconst a: number = 1;\n```');
    const code = root.querySelector('pre code');
    expect(code?.textContent).toBe('const a: number = 1;\n');
    const spans = [...(code?.querySelectorAll('span') ?? [])];
    expect(spans.length).toBeGreaterThan(1);
    expect(spans.every((span) => COLOR_STYLE.test(span.getAttribute('style') ?? ''))).toBe(true);
  });

  it('adds nothing but the class and the colour variables', () => {
    const root = highlighted('```html\n<a href="javascript:alert(1)" onclick="x()">y</a>\n```');
    const elements = [...root.querySelectorAll('pre code *')];
    expect(elements.length).toBeGreaterThan(0);
    expect(elements.every((element) => element.tagName === 'SPAN' && element.getAttributeNames().toSorted().join(',') === 'class,style')).toBe(true);
    expect(root.querySelector('a')).toBeNull();
  });

  it.each([
    ['an unknown language', '```cobol\nDISPLAY "x".\n```'],
    ['no language', '```\nconst a = 1;\n```'],
    ['inline code', '`const a = 1;`'],
    ['a markup-ish info string', '```"><script>alert(1)</script>\nconst a = 1;\n```'],
    ['an over-long line', `\`\`\`js\n${'a'.repeat(501)}\n\`\`\``],
  ])('keeps %s plain', (_name, markdown) => {
    const root = highlighted(markdown);
    expect(root.querySelector('code span')).toBeNull();
    expect(root.querySelector('script')).toBeNull();
  });

  it('keeps an attribute-ish info string inert (the first word picks the language)', () => {
    const root = highlighted('```js onerror=alert(1)\nconst a = 1;\n```');
    expect(root.querySelector('[onerror]')).toBeNull();
    expect(root.querySelector('code span')).not.toBeNull();
  });

  it.each([
    ['no allowance', 0, false],
    ['an allowance one short of the block', 12, false],
    ['an allowance that fits the block', 13, true],
  ])('highlights within the allowance it is given (%s)', (_name, highlightChars, coloured) => {
    const root = render(
      <CodeHighlighterProvider highlighter={highlighter}>
        <PostMarkdown markdown={'```ts\nconst a = 1;\n```'} attachments={none} anchor={Anchor} highlightChars={highlightChars} />
      </CodeHighlighterProvider>,
    ).container;
    expect(root.querySelector('pre code')?.textContent).toHaveLength(13);
    expect(root.querySelector('code span') !== null).toBe(coloured);
  });

  it.each([
    ['3 999 characters (the fence adds a newline: 4 000)', 9, 3999 - 9 * 400, true],
    ['4 000 characters (4 001 with the newline)', 9, 4000 - 9 * 400, false],
  ])('applies the block cap to the code as the parser hands it over: %s', (_name, fullLines, lastLine, coloured) => {
    const code = [...Array.from({ length: fullLines }, () => 'x'.repeat(399)), 'y'.repeat(lastLine)].join('\n');
    const root = highlighted(`\`\`\`js\n${code}\n\`\`\``);
    expect(root.querySelector('pre code')?.textContent).toBe(`${code}\n`);
    expect(root.querySelector('code span') !== null).toBe(coloured);
  });

  const uiFence = (spec: unknown): string => `\`\`\`ui\n${JSON.stringify(spec)}\n\`\`\``;

  it('draws a ui fence instead of colouring it', () => {
    const html = renderToString(tree(uiFence(UI_KIND_BY_TYPE.Bar.example)));
    expect(html).toContain('<svg');
    expect(html).not.toContain('--shiki-dark');
  });

  it('leaves code inside a ui Text plain (a Text has no highlight budget of its own)', () => {
    const text = { root: 't', elements: { t: { type: 'Text', props: { markdown: '```ts\nconst a = 1;\n```' } } } };
    const root = highlighted(uiFence(text));
    expect(root.querySelector('pre code')?.textContent).toContain('const a = 1;');
    expect(root.querySelector('code span')).toBeNull();
    expect(highlighted('```ts\nconst a = 1;\n```').querySelector('code span')).not.toBeNull();
  });

  it('stays plain without a provider', () => {
    expect(view('```ts\nconst a = 1;\n```').querySelector('code span')).toBeNull();
  });

  const MIXED = '```tsx\nconst A = () => <div className="a">{1}</div>;\n```\n\n```py\nprint("x")  # c\n```\n\n```cobol\nx\n```';

  /** The markup with each style attribute re-serialized by the CSSOM (React writes it with spaces in the DOM), without
   * the server's Suspense markers (`<!--$-->`, `<!--/$-->`), which a client render does not write. */
  const canonical = (root: HTMLElement): string => {
    const copy = root.cloneNode(true) as HTMLElement;
    for (const element of copy.querySelectorAll<HTMLElement>('[style]')) element.setAttribute('style', element.style.cssText);
    return copy.innerHTML.replaceAll(/<!--\/?\$-->/g, '');
  };

  it('renders the same markup on the client as in SSR', () => {
    const server = document.createElement('div');
    server.innerHTML = renderToString(tree(MIXED));
    expect(server.querySelectorAll('code span').length).toBeGreaterThan(10);
    expect(canonical(highlighted(MIXED))).toBe(canonical(server));
  });

  it('hydrates the server markup without a mismatch', async () => {
    const markdown = MIXED;
    const html = renderToString(tree(markdown));
    expect(html).toContain('--shiki-dark:');
    const container = document.createElement('div');
    container.innerHTML = html;
    const onRecoverableError = vi.fn<(error: unknown) => void>();
    await act(async () => {
      hydrateRoot(container, tree(markdown), { onRecoverableError });
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    const server = document.createElement('div');
    server.innerHTML = html;
    expect(container.innerHTML).toBe(server.innerHTML);
  });
});

describe('PostMarkdown ui fences', () => {
  const lineFence = `\`\`\`ui\n${JSON.stringify(UI_KIND_BY_TYPE.Line.example)}\n\`\`\``;
  const markdown = `前の文\n\n${lineFence}\n\n後の文`;

  it('draws the chart SVG in the server markup, before hydration', () => {
    const html = renderToString(<PostMarkdown markdown={markdown} attachments={none} anchor={Anchor} />);

    expect(html).toContain('<svg');
    expect(html).toContain('室温');
    expect(html).not.toContain('<ui-fence');
    expect(html).not.toContain('&quot;elements&quot;');
  });

  it('hydrates the drawn fence without a mismatch', async () => {
    const tree = <PostMarkdown markdown={markdown} attachments={none} anchor={Anchor} />;
    const html = renderToString(tree);
    const container = document.createElement('div');
    container.innerHTML = html;
    const onRecoverableError = vi.fn<(error: unknown) => void>();
    const consoleError = vi.spyOn(console, 'error');
    await act(async () => {
      hydrateRoot(container, tree, { onRecoverableError });
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each([
    ['a run past the fenced-code cap', [`${'_'.repeat(300)}a${'*'.repeat(300)}`]],
    ['three fences past the fenced-code budget', ['*a'.repeat(1990), '*a'.repeat(1990), '*a'.repeat(1990)]],
  ])('draws specs whose JSON the pre-parse caps (%s)', (_name, texts) => {
    const body = texts.map((text) => `\`\`\`ui\n${JSON.stringify({ root: 't', elements: { t: { type: 'Text', props: { markdown: `${text} 終わり` } } } })}\n\`\`\``).join('\n\n');
    const root = render(<PostMarkdown markdown={body} attachments={none} anchor={Anchor} />).container;

    expect(root.querySelector('pre')).toBeNull();
    expect(root.textContent).not.toContain('"elements"');
    expect(root.textContent?.split('終わり').length).toBe(texts.length + 1);
  });

  it('leaves ui fences as code when they are not allowed', () => {
    const root = render(<PostMarkdown markdown={lineFence} attachments={none} anchor={Anchor} allowUIFences={false} />).container;

    expect(root.querySelector('svg')).toBeNull();
    expect(root.querySelector('pre code')?.textContent).toContain('"Line"');
  });
});

describe('PostMarkdown under a view policy', () => {
  const policy: ViewPolicy = { ...DEFAULT_VIEW_POLICY, fileURL: (id) => `/s/token/files/${id}`, tripLinks: false, live: false };
  const shared = (markdown: string, attachments: readonly ShownAttachment[] = none) =>
    render(
      <ViewPolicyProvider policy={policy}>
        <PostMarkdown markdown={markdown} attachments={attachments} anchor={Anchor} />
      </ViewPolicyProvider>,
    ).container;

  it('takes the image src from the policy (the markdown still names /files/<id>)', () => {
    const root = shared(`![cat](/files/${IMAGE_ID})`, [imageAttachment]);
    expect(root.querySelector('img')?.getAttribute('src')).toBe(`/s/token/files/${IMAGE_ID}`);
  });

  it('sends a markdown link to /files/<id> through the policy too', () => {
    const root = shared(`[資料](/files/${IMAGE_ID}) [x](/files/${IMAGE_ID}?download) [y](/boards)`, [imageAttachment]);
    expect([...root.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([`/s/token/files/${IMAGE_ID}`, `/files/${IMAGE_ID}?download`, '/boards']);
  });

  it('keeps a /files/<id> link as written on the main host', () => {
    const root = render(<PostMarkdown markdown={`[資料](/files/${IMAGE_ID})`} attachments={none} anchor={Anchor} />).container;
    expect(root.querySelector('a')?.getAttribute('href')).toBe(`/files/${IMAGE_ID}`);
  });

  it('shows @◆trip as plain text without trip links, keeping >>N and other links', () => {
    const root = shared('hi @◆AbCdEfGhIj >>1 [x](https://example.com)');
    const mention = [...root.querySelectorAll('span')].find((span) => span.textContent === '@◆AbCdEfGhIj');
    expect(mention).toBeDefined();
    expect(root.querySelector('a[href^="/trips/"]')).toBeNull();
    expect([...root.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['https://example.com']);
    expect(root.querySelector('[data-anchor="1"]')?.textContent).toBe('>>1');
  });
});
