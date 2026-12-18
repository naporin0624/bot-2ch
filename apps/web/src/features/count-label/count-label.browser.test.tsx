import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import '../../styles.css';
import { CountLabel } from './index';

// The real stylesheet: the spoken count is clipped out of sight, and only "(3)" takes room on the line.
describe('CountLabel in a browser', () => {
  it('hides "3 threads" from sight and keeps it in the accessibility tree', async () => {
    await render(<CountLabel count={3} noun="thread" />);

    const spoken = page.getByText('3 threads').element();
    const shown = page.getByText('(3)').element();
    const box = spoken.getBoundingClientRect();
    expect([box.width <= 1 && box.height <= 1, getComputedStyle(spoken).position, shown.getBoundingClientRect().width > 0]).toEqual([true, 'absolute', true]);
    await expect.element(page.getByText('3 threads')).toBeInTheDocument();
  });
});
