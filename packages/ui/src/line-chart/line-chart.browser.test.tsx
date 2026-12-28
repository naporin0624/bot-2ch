import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { LineChart } from './index';
import { textsOutside } from '../_test/svg-overflow';
import '../_test/styles.css';

const T0 = Date.UTC(2026, 11, 20, 0, 0, 0);
const HOUR = 3_600_000;

const renderChart = (points: readonly { t: number; v: number }[]) => render(<LineChart title="勢い" unit="件" timeZone="Asia/Tokyo" series={[{ name: 'レス', points }]} />);

const viewBoxWidth = (svg: Element): number => (svg instanceof SVGSVGElement ? svg.viewBox.baseVal.width : 0);

describe('LineChart', () => {
  it('is an image named by its title that scales by viewBox', async () => {
    await renderChart([
      { t: T0, v: 1 },
      { t: T0 + HOUR, v: 4 },
    ]);
    const svg = page.getByRole('img', { name: '勢い' }).element();
    expect(svg.getAttribute('viewBox')).toBe('0 0 340 220');
    expect(svg.hasAttribute('width')).toBe(false);
    expect(getComputedStyle(svg).width).not.toBe('0px');
  });

  it('draws a single point as a dot with finite path data', async () => {
    await renderChart([{ t: T0, v: 5 }]);
    const svg = page.getByRole('img', { name: '勢い' }).element();
    expect(svg.querySelectorAll('circle')).toHaveLength(1);
    expect(svg.innerHTML).not.toMatch(/NaN/);
  });

  it('draws negative values', async () => {
    await renderChart([
      { t: T0, v: -3 },
      { t: T0 + HOUR, v: 2 },
    ]);
    const svg = page.getByRole('img', { name: '勢い' }).element();
    expect(svg.innerHTML).not.toMatch(/NaN/);
    const [negative, positive] = [...svg.querySelectorAll('circle')].map((dot) => Number(dot.getAttribute('cy')));
    expect(negative).toBeGreaterThan(positive ?? Infinity);
  });

  it.each([
    ['0 to 9,000', 0, 9000],
    ['0 to 120,000', 0, 120_000],
    ['−1,000 to 1,000', -1000, 1000],
    ['0 to 1e20', 0, 1e20],
    ['−1.7e308 to 1.7e308', -1.7e308, 1.7e308],
  ])('keeps every label inside the svg for %s', async (_name, low, high) => {
    await renderChart([
      { t: T0, v: low },
      { t: T0 + HOUR, v: high },
    ]);
    const svg = page.getByRole('img', { name: '勢い' }).element();
    expect(textsOutside(svg)).toEqual([]);
  });

  it('labels a domain of several years with a different date per tick', async () => {
    await renderChart([
      { t: Date.UTC(2023, 3, 1), v: 1 },
      { t: Date.UTC(2026, 11, 1), v: 4 },
    ]);
    const svg = page.getByRole('img', { name: '勢い' }).element();
    const dates = [...svg.querySelectorAll('text')].map((text) => text.textContent ?? '').filter((text) => text.includes('/'));
    expect(dates).toEqual(['2024/01/01', '2025/01/01', '2026/01/01']);
    expect(textsOutside(svg)).toEqual([]);
  });

  it('renders tick text in the display zone and readable at phone width', async () => {
    await page.viewport(390, 800);
    await render(
      <div
        // oxlint-disable-next-line react/forbid-dom-props -- the test fixes the content width it measures against
        style={{ width: 358 }}
      >
        <LineChart
          title="勢い"
          timeZone="Asia/Tokyo"
          series={[
            {
              name: 'レス',
              points: [
                { t: T0, v: 1 },
                { t: T0 + 6 * HOUR, v: 4 },
              ],
            },
          ]}
        />
      </div>,
    );
    const svg = page.getByRole('img', { name: '勢い' }).element();
    const tick = [...svg.querySelectorAll('text')].find((text) => text.textContent === '12:00');
    expect(tick).toBeDefined();
    const scale = svg.getBoundingClientRect().width / viewBoxWidth(svg);
    expect(Number.parseFloat(getComputedStyle(tick ?? svg).fontSize) * scale).toBeGreaterThanOrEqual(11);
  });

  it.each([
    ['six hours', 6 * HOUR],
    ['three days', 3 * 24 * HOUR],
  ])('keeps every tick label inside the svg over %s at phone width', async (_name, span) => {
    await page.viewport(390, 800);
    await render(
      <div
        // oxlint-disable-next-line react/forbid-dom-props -- the test fixes the content width it measures against
        style={{ width: 358 }}
      >
        <LineChart
          title="勢い"
          timeZone="Asia/Tokyo"
          series={[
            {
              name: 'レス',
              points: [
                { t: T0, v: 1 },
                { t: T0 + span, v: 4 },
              ],
            },
          ]}
        />
      </div>,
    );
    const svg = page.getByRole('img', { name: '勢い' }).element();
    const box = svg.getBoundingClientRect();
    const ticks = [...svg.querySelectorAll('text')].filter((text) => /\d\d:\d\d$/.test(text.textContent ?? ''));
    expect(ticks.length).toBeGreaterThan(1);
    for (const tick of ticks) {
      const rect = tick.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(box.left - 0.5);
      expect(rect.right).toBeLessThanOrEqual(box.right + 0.5);
    }
  });

  it.each([30, 45, 60, 90] as const)('turns the time labels %s° and keeps them inside the svg at phone width', async (angle) => {
    await page.viewport(390, 800);
    await render(
      <div
        // oxlint-disable-next-line react/forbid-dom-props -- the test fixes the content width it measures against
        style={{ width: 358 }}
      >
        <LineChart
          title="勢い"
          timeZone="Asia/Tokyo"
          xLabelAngle={angle}
          series={[
            {
              name: 'レス',
              points: [
                { t: Date.UTC(2026, 11, 17, 15), v: 1 },
                { t: Date.UTC(2026, 11, 17, 15) + 4 * 24 * HOUR, v: 4 },
              ],
            },
          ]}
        />
      </div>,
    );
    const svg = page.getByRole('img', { name: '勢い' }).element();
    const box = svg.getBoundingClientRect();
    const ticks = [...svg.querySelectorAll('text')].filter((text) => /\d\d:\d\d$/.test(text.textContent ?? ''));
    expect(ticks.length).toBeGreaterThan(1);
    for (const tick of ticks) {
      expect(tick.getAttribute('transform')).toMatch(new RegExp(`^rotate\\(-${angle} `));
      const rect = tick.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(box.left - 0.5);
      expect(rect.right).toBeLessThanOrEqual(box.right + 0.5);
      expect(rect.bottom).toBeLessThanOrEqual(box.bottom + 0.5);
    }
    const scale = box.width / viewBoxWidth(svg);
    expect(Number.parseFloat(getComputedStyle(ticks[0] ?? svg).fontSize) * scale).toBeGreaterThanOrEqual(11);
  });

  it('leaves the labels flat when they fit (auto)', async () => {
    await renderChart([
      { t: T0, v: 1 },
      { t: T0 + 6 * HOUR, v: 4 },
    ]);
    const svg = page.getByRole('img', { name: '勢い' }).element();
    const ticks = [...svg.querySelectorAll('text')].filter((text) => /\d\d:\d\d$/.test(text.textContent ?? ''));
    expect(ticks.every((tick) => tick.getAttribute('transform') === null)).toBe(true);
  });

  it('keeps text at most 16px when the chart has room', async () => {
    await page.viewport(1280, 800);
    await render(
      <div
        // oxlint-disable-next-line react/forbid-dom-props -- the test fixes the content width it measures against
        style={{ width: 720 }}
      >
        <LineChart title="勢い" timeZone="Asia/Tokyo" series={[{ name: 'レス', points: [{ t: T0, v: 1 }] }]} />
      </div>,
    );
    const svg = page.getByRole('img', { name: '勢い' }).element();
    expect(Number.parseFloat(getComputedStyle(svg.querySelector('text') ?? svg).fontSize) * (svg.getBoundingClientRect().width / viewBoxWidth(svg))).toBeLessThanOrEqual(16);
  });

  it('puts the values in a table with times in the display zone', async () => {
    await renderChart([{ t: T0, v: 1 }]);
    await page.getByText('値を表で見る').click();
    await expect.element(page.getByRole('cell', { name: '2026-12-20 09:00' })).toBeVisible();
  });
});
