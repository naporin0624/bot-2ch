import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { ButtonGroup } from './index';
import '../_test/styles.css';

type Pair = readonly [number, number];

const OPTIONS: readonly { readonly value: Pair; readonly label: string }[] = [
  { value: [0, 1], label: 'A' },
  { value: [2, 3], label: 'B' },
  { value: [4, 5], label: 'C' },
];

const samePair = (a: Pair, b: Pair): boolean => a[0] === b[0] && a[1] === b[1];

describe('ButtonGroup', () => {
  it('selects the option matching value with isEqual', async () => {
    await render(<ButtonGroup options={OPTIONS} value={[2, 3]} onChange={vi.fn<(value: Pair) => void>()} isEqual={samePair} aria-label="Mode" />);

    await expect.element(page.getByRole('radio', { name: 'B' })).toBeChecked();
    await expect.element(page.getByRole('radio', { name: 'A' })).not.toBeChecked();
    const selected = getComputedStyle(page.getByRole('radio', { name: 'B' }).element()).color;
    const idle = getComputedStyle(page.getByRole('radio', { name: 'A' }).element()).color;
    expect(selected).not.toBe(idle);
  });

  it('keeps the selected colour while the selected option is hovered', async () => {
    await render(<ButtonGroup options={OPTIONS} value={[2, 3]} onChange={vi.fn<(value: Pair) => void>()} isEqual={samePair} aria-label="Mode" />);
    const option = page.getByRole('radio', { name: 'B' });
    const selected = getComputedStyle(option.element()).color;
    await userEvent.hover(option);
    await expect.element(option).toHaveAttribute('data-hovered');
    expect(getComputedStyle(option.element()).color).toBe(selected);
  });

  it('calls onChange with the option value', async () => {
    const spy = vi.fn<(value: Pair) => void>();
    await render(<ButtonGroup options={OPTIONS} value={OPTIONS[0]?.value ?? [0, 1]} onChange={spy} aria-label="Mode" />);

    await userEvent.click(page.getByRole('radio', { name: 'C' }));
    expect(spy).toHaveBeenCalledWith([4, 5]);
  });
});
