import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { FieldRow } from './field-row';
import '../_test/styles.css';

describe('FieldRow', () => {
  it('marks the label data-modified only when modified', async () => {
    const { rerender } = await render(
      <FieldRow label="強さ" modified={false} labelElement="div">
        <input aria-label="強さ" />
      </FieldRow>,
    );
    const label = page.getByText('強さ', { exact: true }).element().parentElement;
    expect(label?.hasAttribute('data-modified')).toBe(false);

    await rerender(
      <FieldRow label="強さ" modified labelElement="div">
        <input aria-label="強さ" />
      </FieldRow>,
    );
    expect(page.getByText('強さ', { exact: true }).element().parentElement?.hasAttribute('data-modified')).toBe(true);
  });

  it('double-click calls onReset', async () => {
    const spy = vi.fn<() => void>();
    await render(
      <FieldRow label="強さ" modified onReset={spy} labelElement="div">
        <input aria-label="強さ" />
      </FieldRow>,
    );
    await userEvent.dblClick(page.getByText('強さ', { exact: true }));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('hideLabel renders only children', async () => {
    const { container } = await render(
      <FieldRow label="強さ" modified={false} hideLabel labelElement="div">
        <input aria-label="強さ" />
      </FieldRow>,
    );
    expect(page.getByText('強さ', { exact: true }).elements()).toHaveLength(0);
    expect(container.firstElementChild?.children).toHaveLength(1);
    expect(container.firstElementChild?.firstElementChild?.tagName).toBe('INPUT');
  });

  it('labelElement span renders a span', async () => {
    await render(
      <FieldRow label="間隔" modified={false} labelElement="span">
        <input aria-label="間隔" />
      </FieldRow>,
    );
    expect(page.getByText('間隔', { exact: true }).element().parentElement?.tagName).toBe('SPAN');
  });
});
