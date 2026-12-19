import type { HotSort } from '@bot-2ch/domain/hot';
import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import '../../../styles.css';
import { HotSortSwitch } from './index';

// Keyboard: Tab lands on the selected order, the arrow keys move between the two, Space picks one.
describe('HotSortSwitch in a browser', () => {
  it('is one radio group: Tab focuses Hot, ArrowRight moves to Latest and Space selects it', async () => {
    const onSort = vi.fn<(sort: HotSort) => void>();
    await render(<HotSortSwitch sort="momentum" onSort={onSort} />);

    await userEvent.tab();
    await expect.element(page.getByRole('radio', { name: 'Hot' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(page.getByRole('radio', { name: 'Latest' })).toHaveFocus();
    await userEvent.keyboard(' ');

    expect(onSort.mock.calls).toEqual([['latest']]);
    await expect.element(page.getByRole('radiogroup', { name: 'Sort threads by' })).toBeInTheDocument();
  });

  it('keeps the selected order selected when it is pressed again', async () => {
    const onSort = vi.fn<(sort: HotSort) => void>();
    await render(<HotSortSwitch sort="latest" onSort={onSort} />);
    const latest = page.getByRole('radio', { name: 'Latest' });
    const keys = vi.fn<(key: string) => void>();
    latest.element().addEventListener('keydown', (event) => keys(event instanceof KeyboardEvent ? event.key : ''));

    // The checks below hold even if nothing is pressed, so first prove the press reached the radio (issue #15).
    latest.element().focus();
    await userEvent.keyboard(' ');
    expect(keys.mock.calls).toEqual([[' ']]);

    expect(onSort).not.toHaveBeenCalled();
    await expect.element(latest).toHaveAttribute('aria-checked', 'true');
  });

  it('marks the selected order with the accent colour', async () => {
    await render(<HotSortSwitch sort="latest" onSort={vi.fn<(sort: HotSort) => void>()} />);

    const selected = getComputedStyle(page.getByRole('radio', { name: 'Latest' }).element()).backgroundColor;
    const other = getComputedStyle(page.getByRole('radio', { name: 'Hot' }).element()).backgroundColor;
    expect(selected).not.toBe(other);
  });
});
