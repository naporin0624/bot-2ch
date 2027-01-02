import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { overlappingTexts, textsOutside } from '../_test/svg-overflow';
import { ArrowMarker } from './arrow-marker';
import { DiagramFrame } from './diagram-frame';
import * as styles from './styles.css';
import { TextLines } from './text-lines';
import { wrapLabel } from './wrap-label';
import '../_test/styles.css';

const drawWide = async (): Promise<Element> => {
  const block = wrapLabel('あ'.repeat(40));
  await page.viewport(375, 667);
  await render(
    <DiagramFrame title="構成" width={900} height={block.height}>
      <defs>
        <ArrowMarker id="arrow" />
      </defs>
      <TextLines block={block} x={0} y={0} anchor="start" />
      <line x1={200} x2={900} y1={8} y2={8} data-line="dashed" markerEnd="url(#arrow)" className={styles.line} />
    </DiagramFrame>,
  );
  return page.getByRole('img', { name: '構成' }).element();
};

describe('DiagramFrame', () => {
  it('keeps the drawing at its size and scrolls in its own box, which the keyboard can reach', async () => {
    const svg = await drawWide();
    const box = page.getByRole('region', { name: '構成' }).element();
    expect(svg.getBoundingClientRect().width).toBe(916);
    expect(box.clientWidth).toBeLessThanOrEqual(375);
    expect(box.scrollWidth).toBe(916);
    expect(box.getAttribute('tabindex')).toBe('0');
  });

  it('draws every line of a wrapped label at 12px, apart and inside', async () => {
    const svg = await drawWide();
    const texts = [...svg.querySelectorAll('text')];
    expect(texts.map((text) => text.textContent).join('')).toBe('あ'.repeat(40));
    expect(texts.map((text) => getComputedStyle(text).fontSize)).toEqual(texts.map(() => '12px'));
    expect(textsOutside(svg)).toEqual([]);
    expect(overlappingTexts(svg)).toEqual([]);
  });

  it('dashes a dashed line', async () => {
    const svg = await drawWide();
    expect(getComputedStyle(svg.querySelector('line') ?? svg).strokeDasharray).not.toBe('none');
  });

  it('scrolls sideways with the arrow keys once focused', async () => {
    await drawWide();
    const box = page.getByRole('region', { name: '構成' }).element();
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
