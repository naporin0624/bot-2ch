import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { DataTable } from './index';
import '../_test/styles.css';

const columns = [{ label: '曜日' }, { label: '担当' }, { label: '件数' }];
const rows = [
  ['月', '父', 12],
  ['火', '母', 8],
];
const wide = Array.from({ length: 10 }, (_, i) => ({ label: `とても長い見出し ${i}` }));

describe('DataTable', () => {
  it('names the table by its title and reads its headings and cells', async () => {
    await render(<DataTable title="当番" columns={columns} rows={rows} />);
    await expect.element(page.getByRole('table', { name: '当番' })).toBeVisible();
    await expect.element(page.getByRole('columnheader', { name: '担当' })).toBeVisible();
    await expect.element(page.getByRole('cell', { name: '12' })).toBeVisible();
    expect(page.getByRole('row').elements()).toHaveLength(3);
  });

  it('aligns a column of numbers to the end with its heading, and text to the start', async () => {
    await render(<DataTable title="当番" columns={columns} rows={rows} />);
    const alignOf = (role: 'cell' | 'columnheader', name: string): string => getComputedStyle(page.getByRole(role, { name, exact: true }).element()).textAlign;
    expect([alignOf('columnheader', '件数'), alignOf('cell', '12')]).toEqual(['end', 'end']);
    expect([alignOf('columnheader', '担当'), alignOf('cell', '父')]).toEqual(['start', 'start']);
  });

  it('follows the alignment a column asks for', async () => {
    await render(
      <DataTable
        title="t"
        columns={[
          { label: 'a', align: 'end' },
          { label: 'b', align: 'start' },
        ]}
        rows={[['x', 1]]}
      />,
    );
    expect(getComputedStyle(page.getByRole('cell', { name: 'x' }).element()).textAlign).toBe('end');
    expect(getComputedStyle(page.getByRole('cell', { name: '1' }).element()).textAlign).toBe('start');
  });

  it('on a phone keeps every cell on one line and scrolls sideways inside its own box', async () => {
    await page.viewport(375, 800);
    await render(<DataTable title="広い表" columns={wide} rows={[wide.map(() => '折り返さない長めの文章')]} />);
    const box = page.getByRole('region', { name: '広い表' }).element();
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
    for (const cell of box.querySelectorAll('th, td')) expect(getComputedStyle(cell).whiteSpace).toBe('nowrap');
    await page.viewport(1280, 800);
  });

  it('can be reached with Tab, so the keyboard can scroll it, and draws its ring inside', async () => {
    await render(<DataTable title="当番" columns={columns} rows={rows} />);
    await userEvent.keyboard('{Tab}');
    const box = page.getByRole('region', { name: '当番' }).element();
    expect(document.activeElement).toBe(box);
    expect(getComputedStyle(box).outlineOffset).toBe('-2px');
    expect(getComputedStyle(box, '::after').content).toBe('none');
  });

  it('scrolls sideways with the arrow keys once focused', async () => {
    await page.viewport(390, 800);
    await render(<DataTable title="広い表" columns={wide} rows={[wide.map((_, i) => i)]} />);
    const box = page.getByRole('region', { name: '広い表' }).element();
    await userEvent.tab();
    expect(document.activeElement).toBe(box);
    // Chromium scrolls a focused box by itself and WebKit does not: only a handled key shows that both do.
    const handled: boolean[] = [];
    window.addEventListener('keydown', (event) => handled.push(event.defaultPrevented), { once: true });
    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => box.scrollLeft).toBeGreaterThan(0);
    await expect.poll(() => handled).toEqual([true]);
  });
});
