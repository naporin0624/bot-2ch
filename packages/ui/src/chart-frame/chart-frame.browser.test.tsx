import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { ChartFrame, chartSeriesColor } from './index';
import { tokenColor } from '../_test/token-color';
import '../_test/styles.css';

const table = {
  columns: ['時刻', '件数', '返信'],
  rows: [
    ['10:00', '12', '3'],
    ['11:00', '40', '7'],
  ],
} as const;
const legend = [
  { name: 'レス', colorIndex: 0 },
  { name: '返信', colorIndex: 1 },
] as const;

const renderFrame = () =>
  render(
    <ChartFrame title="スレの勢い" legend={legend} table={table}>
      <canvas aria-label="plot" width="100" height="40" />
    </ChartFrame>,
  );

describe('ChartFrame', () => {
  it('names the figure by its title', async () => {
    await renderFrame();
    await expect.element(page.getByRole('figure', { name: 'スレの勢い' })).toBeVisible();
  });

  it('renders the chart it wraps', async () => {
    await renderFrame();
    await expect.element(page.getByLabelText('plot')).toBeVisible();
  });

  it('shows each legend entry as a name and a swatch in its series colour', async () => {
    await renderFrame();
    const item = page.getByRole('listitem').filter({ hasText: 'レス' }).element();
    const swatch = item.querySelector('[data-series]');
    if (swatch === null) throw new Error('legend entry has no swatch');
    expect(swatch.getAttribute('data-series')).toBe('1');
    expect(getComputedStyle(swatch).backgroundColor).toBe(tokenColor('--colors-chart-series-1'));
    await expect.element(page.getByRole('listitem').filter({ hasText: '返信' })).toBeVisible();
  });

  it('keeps the values in a closed details until it is opened, then reads them as a table', async () => {
    await renderFrame();
    const summary = page.getByText('値を表で見る', { exact: true });
    await expect.element(summary).toBeVisible();
    const details = summary.element().closest('details');
    expect(details?.open).toBe(false);
    await summary.click();
    expect(details?.open).toBe(true);
    await expect.element(page.getByRole('table')).toBeVisible();
    await expect.element(page.getByRole('columnheader', { name: '件数' })).toBeVisible();
    await expect.element(page.getByRole('row').filter({ hasText: '11:00' })).toHaveTextContent('11:00407');
    expect(page.getByRole('row').elements()).toHaveLength(3);
  });
});

describe('ChartFrame with repeated labels', () => {
  it('keeps every identical row and repeated column name without a React key warning', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await render(
      <ChartFrame
        title="同じ値"
        legend={[
          { name: 'レス', colorIndex: 0 },
          { name: 'レス', colorIndex: 0 },
        ]}
        table={{
          columns: ['値', '値'],
          rows: [
            ['a', '1'],
            ['a', '1'],
            ['a', '1'],
          ],
        }}
      >
        <canvas aria-label="plot" width="10" height="10" />
      </ChartFrame>,
    );
    await page.getByText('値を表で見る', { exact: true }).click();
    expect(page.getByRole('row').elements()).toHaveLength(4);
    expect(page.getByRole('columnheader').elements()).toHaveLength(2);
    expect(page.getByRole('listitem').elements()).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('names the table after the chart', async () => {
    await renderFrame();
    await page.getByText('値を表で見る', { exact: true }).click();
    await expect.element(page.getByRole('table', { name: 'スレの勢い' })).toBeVisible();
  });
});

describe('ChartFrame legend', () => {
  it('names the legend list', async () => {
    await renderFrame();
    await expect.element(page.getByRole('list', { name: '凡例' })).toBeVisible();
  });

  it('draws no list for an empty legend', async () => {
    await render(
      <ChartFrame title="棒" legend={[]} table={table}>
        <canvas aria-label="plot" width="10" height="10" />
      </ChartFrame>,
    );
    expect(page.getByRole('list').elements()).toHaveLength(0);
  });

  it('colours every swatch slot by its data-series attribute alone', async () => {
    const all = Array.from({ length: 9 }, (_, index) => ({ name: `s${index}`, colorIndex: index }));
    await render(
      <ChartFrame title="色" legend={all} table={table}>
        <canvas aria-label="plot" width="10" height="10" />
      </ChartFrame>,
    );
    const swatches = [...document.querySelectorAll('[data-series]')];
    expect(swatches.map((swatch) => swatch.getAttribute('data-series'))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '1']);
    for (const swatch of swatches) {
      expect(getComputedStyle(swatch).backgroundColor).toBe(tokenColor(`--colors-chart-series-${swatch.getAttribute('data-series') ?? ''}`));
    }
    expect(new Set(swatches.map((swatch) => swatch.className)).size).toBe(1);
  });
});

describe('ChartFrame legend markers', () => {
  it('draws the shape of a series in its colour in place of the square', async () => {
    const screen = await render(
      <ChartFrame title="点" legend={[{ name: 'a', colorIndex: 1, marker: 'M0,-5L5,5L-5,5Z' }]} table={table}>
        <canvas aria-label="plot" width="10" height="10" />
      </ChartFrame>,
    );
    const item = page.getByRole('listitem').element();
    expect(item.querySelector('path')?.getAttribute('d')).toBe('M0,-5L5,5L-5,5Z');
    expect(item.querySelector('path')?.getAttribute('fill')).toBe('var(--colors-chart-series-2)');
    expect(screen.container.querySelector('[data-series]')).toBeNull();
  });
});

describe('chartSeriesColor', () => {
  it('maps an index to the series token and wraps after eight', () => {
    expect(chartSeriesColor(0)).toBe('var(--colors-chart-series-1)');
    expect(chartSeriesColor(7)).toBe('var(--colors-chart-series-8)');
    expect(chartSeriesColor(8)).toBe(chartSeriesColor(0));
    expect(chartSeriesColor(11)).toBe('var(--colors-chart-series-4)');
    expect(chartSeriesColor(-1)).toBe('var(--colors-chart-series-8)');
  });

  it('lets the keyboard reach and scroll a value table wider than the frame, and adds no stop for one that fits', async () => {
    await page.viewport(375, 667);
    const wide = { columns: Array.from({ length: 12 }, (_, i) => `長い見出し ${i}`), rows: [Array.from({ length: 12 }, () => '1')] };
    const { rerender } = await render(
      <ChartFrame title="勢い" legend={[]} table={wide}>
        {null}
      </ChartFrame>,
    );
    await page.getByText('値を表で見る', { exact: true }).click();
    const box = page.getByRole('group', { name: '勢いの値' });
    await expect.element(box).toBeVisible();
    await userEvent.tab();
    expect(document.activeElement).toBe(box.element());
    expect(getComputedStyle(box.element()).outlineStyle).toBe('solid');
    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => box.element().scrollLeft).toBeGreaterThan(0);

    await rerender(
      <ChartFrame title="勢い" legend={[]} table={{ columns: ['a'], rows: [['1']] }}>
        {null}
      </ChartFrame>,
    );
    await expect.poll(() => page.getByRole('group', { name: '勢いの値' }).elements().length).toBe(0);
    await page.viewport(1280, 800);
  });
});
