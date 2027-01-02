import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { css } from '#styled/css';
import { ScrollBox } from './index';
import '../_test/styles.css';

const box = css({ overflowX: 'auto', whiteSpace: 'nowrap', ringInset: 'accent' });

const Sample = ({ text }: { readonly text: string }) => (
  <>
    <ScrollBox as="pre" label="コード" className={box}>
      {text}
    </ScrollBox>
    <button type="button">after</button>
  </>
);

describe('ScrollBox', () => {
  it('is no stop and has no name while its content fits', async () => {
    await render(<Sample text="short" />);
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('after');
    expect(page.getByRole('group').elements()).toEqual([]);
  });

  it('is a named stop with a ring while its content is wider, and the arrows scroll it', async () => {
    await render(<Sample text={'x'.repeat(2000)} />);
    const group = page.getByRole('group', { name: 'コード' });
    await expect.element(group).toBeVisible();
    await userEvent.tab();
    expect(document.activeElement).toBe(group.element());
    expect(getComputedStyle(group.element()).outlineStyle).toBe('solid');
    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => group.element().scrollLeft).toBeGreaterThan(0);
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await expect.poll(() => group.element().scrollLeft).toBe(0);
  });

  it('leaves Shift and an arrow to the text selection', async () => {
    await render(<Sample text={'word '.repeat(400)} />);
    const group = page.getByRole('group', { name: 'コード' });
    await expect.element(group).toBeVisible();
    await userEvent.dblClick(group, { position: { x: 10, y: 8 } });
    const before = String(getSelection()).length;
    expect(before).toBeGreaterThan(0);
    await userEvent.keyboard('{Shift>}{ArrowRight}{ArrowRight}{ArrowRight}{/Shift}');
    expect(String(getSelection()).length).toBeGreaterThan(before);
    expect(group.element().scrollLeft).toBe(0);
  });

  it('becomes a stop when its content grows without a taller box, and stops being one when it shrinks', async () => {
    const { rerender } = await render(<Sample text="short" />);
    await rerender(<Sample text={'x'.repeat(2000)} />);
    await expect.element(page.getByRole('group', { name: 'コード' })).toBeVisible();
    await rerender(<Sample text="short" />);
    await expect.poll(() => page.getByRole('group').elements().length).toBe(0);
  });
});
