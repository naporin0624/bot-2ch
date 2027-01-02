import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { imageAttachment } from '../../../server/attachment.fixture';
import '../../../styles.css';
import { DEFAULT_VIEW_POLICY, ViewPolicyProvider } from '../../share/view-policy';
import { PostMarkdown, type ReplyAnchorComponent } from './index';

// Markdown tables at phone width with the real stylesheet: one line per row, and only the table's own box scrolls.

const PHONE = { width: 375, height: 667 } as const;
const LONG = '折り返されると列の対応が読めなくなるので、長い日本語の文もそのまま一行に収まって横に送れるはずです';
const TABLE = [
  '| 項目 | 説明 | リンク | コード |',
  '| --- | --- | --- | --- |',
  `| 一 | ${LONG} | [とても長いリンクの文字がここに入ります](https://example.com/a) | \`const answer = await fetchTheAnswer();\` |`,
  '| 二 | 短い | https://example.com/a/very/long/path/that/would/break/anywhere | `x` |',
].join('\n');

const Anchor: ReplyAnchorComponent = ({ children }) => <span>{children}</span>;

const setup = async (markdown: string) => {
  await page.viewport(PHONE.width, PHONE.height);
  await render(<PostMarkdown markdown={markdown} attachments={[]} anchor={Anchor} />);
};

const scroller = () => page.getByRole('group', { name: '表' });

/** How many lines the text of `element` takes: the distinct tops of its text boxes, a few px of baseline shift apart. */
const linesOf = (element: Element): number => {
  const range = document.createRange();
  range.selectNodeContents(element);
  const tops = Array.from(range.getClientRects(), (rect) => rect.top + rect.height / 2).toSorted((a, b) => a - b);
  return tops.filter((top, index) => index === 0 || top - (tops[index - 1] ?? 0) > 8).length;
};

afterEach(async () => {
  await page.viewport(1280, 800);
});

describe('PostMarkdown tables on a phone', () => {
  it('keeps every cell on one line: long Japanese, links and inline code', async () => {
    await setup(TABLE);
    await expect.element(page.getByRole('table')).toBeInTheDocument();

    const cells = [...page.getByRole('columnheader').elements(), ...page.getByRole('cell').elements()];

    expect(cells).toHaveLength(12);
    expect(cells.map(linesOf)).toEqual(cells.map(() => 1));
  });

  it('scrolls sideways inside its own box, and the page does not', async () => {
    await setup(TABLE);

    const box = scroller().element();
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    expect(box.getBoundingClientRect().right).toBeLessThanOrEqual(PHONE.width);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE.width);

    box.scrollLeft = box.scrollWidth;
    const last = page.getByRole('columnheader', { name: 'コード' }).element().getBoundingClientRect();
    expect(last.right).toBeLessThanOrEqual(PHONE.width);
  });

  it('is reached and scrolled from the keyboard, with a visible focus ring', async () => {
    await setup(TABLE);

    await userEvent.tab();
    const box = scroller().element();
    expect(document.activeElement).toBe(box);
    expect(getComputedStyle(box).outlineStyle).toBe('solid');

    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => box.scrollLeft).toBeGreaterThan(0);
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await expect.poll(() => box.scrollLeft).toBe(0);
  });

  it('keeps the table a table: rows, headers and cells keep their roles', async () => {
    await setup(TABLE);

    const table = page.getByRole('table').element();
    expect(getComputedStyle(table).display).toBe('table');
    expect(page.getByRole('row').elements()).toHaveLength(3);
    expect(page.getByRole('columnheader').elements()).toHaveLength(4);
  });

  it('is as narrow as its content where it fits', async () => {
    await setup('| a | b |\n| - | - |\n| 1 | 2 |');

    const box = scroller().element();
    expect(box.scrollWidth).toBe(box.clientWidth);
    expect(page.getByRole('table').element().getBoundingClientRect().width).toBeLessThan(PHONE.width / 2);
  });
});

describe('PostMarkdown code on a phone', () => {
  const code = (line: string) => `\`\`\`\n${line}\n\`\`\`\n\n[after](https://example.com/after)`;

  it('is reached and scrolled from the keyboard where a line is wider than the screen', async () => {
    await setup(code('x'.repeat(400)));
    const box = page.getByRole('group', { name: 'コード' });
    await expect.element(box).toBeVisible();

    await userEvent.tab();
    expect(document.activeElement).toBe(box.element());
    expect(getComputedStyle(box.element()).outlineStyle).toBe('solid');
    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => box.element().scrollLeft).toBeGreaterThan(0);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE.width);
  });

  it('is no stop where every line fits', async () => {
    await setup(code('const a = 1;'));
    await expect.element(page.getByText('const a = 1;')).toBeVisible();
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(document.querySelector('pre')?.hasAttribute('tabindex')).toBe(false);
    expect(page.getByRole('group').elements()).toEqual([]);
  });
});

describe('a picture in a post', () => {
  const drawn = (width: number, height: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`)}`;

  it.each([
    ['the stored sides', 960, 600],
    ['other sides', 600, 960],
  ])('has the box of its stored size, whatever it loads with: %s', async (_name, width, height) => {
    await page.viewport(PHONE.width, PHONE.height);
    await render(
      <ViewPolicyProvider policy={{ ...DEFAULT_VIEW_POLICY, fileURL: () => drawn(width, height) }}>
        <PostMarkdown markdown={`![](/files/${imageAttachment.id})`} attachments={[{ ...imageAttachment, width: 960, height: 600 }]} anchor={Anchor} />
      </ViewPolicyProvider>,
    );
    await vi.waitFor(() => expect(document.querySelector('img')?.naturalWidth).toBe(width));
    const image = document.querySelector('img')?.getBoundingClientRect() ?? new DOMRect();

    expect(image.width).toBeGreaterThan(300);
    expect(Math.abs(image.width / image.height - 1.6)).toBeLessThan(0.02);
  });
});
