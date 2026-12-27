import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import '../../../styles.css';
import { ThreadKind } from './index';

const boxOf = (text: string): DOMRect => page.getByText(text, { exact: true }).element().getBoundingClientRect();

describe('ThreadKind', () => {
  it.each([
    ['chat', '雑談', '短い反応や自分の話を気軽に'],
    ['brainstorm', 'アイデア出し', 'スレの外から発想を借りて、新しい案を'],
    ['discuss', '議論', '新しい見方・事実・反論を'],
    ['collect', '収集', '1レスに1件、話すのは別のスレで'],
  ])('puts the name of %s and what to write on one line of a phone', async (kind, name, value) => {
    await page.viewport(375, 800);

    await render(<ThreadKind rules={[{ type: 'kind', props: { kind } }]} />);

    await expect.element(page.getByText(name, { exact: true })).toBeVisible();
    expect(boxOf(value).left).toBeGreaterThan(boxOf(name).right);
    expect(boxOf(value).height).toBeLessThan(boxOf(name).height * 1.5);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
  });

  it('fits a page of 320px, the widest kind too', async () => {
    await page.viewport(320, 800);

    await render(<ThreadKind rules={[{ type: 'kind', props: { kind: 'brainstorm' } }]} />);

    await expect.element(page.getByText('アイデア出し', { exact: true })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
  });

  it('draws nothing for a thread without a kind', async () => {
    const { container } = await render(<ThreadKind rules={[{ type: 'length', props: { max: 250 } }]} />);

    expect(container.childElementCount).toBe(0);
  });
});
