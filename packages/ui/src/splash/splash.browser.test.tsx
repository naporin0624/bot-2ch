import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { cdp, page } from 'vitest/browser';
import { Splash } from './index';
import { tokenColor } from '../_test/token-color';
import '../_test/styles.css';

const layersOf = (container: HTMLElement): readonly HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[data-layer]')];

const frontOf = (container: HTMLElement): HTMLElement => {
  const front = container.querySelector<HTMLElement>('[data-layer="front"]');
  if (front === null) throw new Error('front layer missing');
  return front;
};

const cssRulesOf = (sheet: CSSStyleSheet): readonly CSSRule[] => {
  try {
    return [...sheet.cssRules];
  } catch {
    return [];
  }
};

const nestedRulesOf = (rule: CSSRule): readonly CSSRule[] => ('cssRules' in rule && rule.cssRules instanceof CSSRuleList ? [rule, ...[...rule.cssRules].flatMap(nestedRulesOf)] : [rule]);

/** One step of a keyframes rule as the page's stylesheets declare it. */
const keyframeOf = (name: string, keyText: string): CSSKeyframeRule | undefined =>
  [...document.styleSheets]
    .flatMap(cssRulesOf)
    .flatMap(nestedRulesOf)
    .filter((rule): rule is CSSKeyframesRule => rule instanceof CSSKeyframesRule && rule.name === name)
    .map((rule) => rule.findRule(keyText))
    .find((step) => step !== null) ?? undefined;

const emulateReducedMotion = async (value: 'reduce' | ''): Promise<void> => {
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
};

describe('Splash', () => {
  afterEach(async () => {
    await emulateReducedMotion('');
  });

  it('announces loading to assistive tech', async () => {
    await render(<Splash />);
    await expect.element(page.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });

  it('holds text a screen reader can announce, not just a label', async () => {
    await render(<Splash />);
    await expect.element(page.getByRole('status', { name: 'Loading' })).toMatchTextContent('Loading');
  });

  it('settles the front layer on the same glow token the reduced-motion still shows', async () => {
    await render(<Splash />);
    const settled = keyframeOf('splashFront', '70%, 85%');
    expect(settled?.style.boxShadow).toContain('var(--shadows-glow-accent)');
  });

  it('peaks the glow on its own shadow token, so the accent colour stays in one place', async () => {
    await render(<Splash />);
    const peak = keyframeOf('splashFront', '50%');
    expect(peak?.style.boxShadow).toContain('var(--shadows-glow-accent-strong)');
  });

  it('draws three layers with the front one in the accent colour', async () => {
    const { container } = await render(<Splash />);
    expect(layersOf(container).map((layer) => layer.dataset.layer)).toEqual(['back', 'middle', 'front']);
    expect(getComputedStyle(frontOf(container)).backgroundColor).toBe(tokenColor('--colors-accent-base'));
  });

  it('shows the wordmark', async () => {
    await render(<Splash />);
    await expect.element(page.getByText('BOT-2CH')).toBeVisible();
  });

  it('stacks the middle and front layers onto the back one', async () => {
    const { container } = await render(<Splash />);
    const names = layersOf(container).map((layer) => getComputedStyle(layer).animationName);
    expect(names[0]).toBe('none');
    expect(names[1]).not.toBe('none');
    expect(names[2]).not.toBe('none');
  });

  it('starts with only the back layer showing, so a splash that leaves at once never flashes the glow', async () => {
    const { container } = await render(<Splash />);
    for (const animation of container.ownerDocument.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
    }
    const opacities = layersOf(container).map((layer) => parseFloat(getComputedStyle(layer).opacity));
    expect(opacities).toEqual([1, 0, 0]);
  });

  it('holds the stacked icon still under prefers-reduced-motion', async () => {
    await emulateReducedMotion('reduce');
    const { container } = await render(<Splash />);
    const still = layersOf(container).map((layer) => [layer.dataset.layer, getComputedStyle(layer).animationName, parseFloat(getComputedStyle(layer).opacity)]);
    expect(still).toEqual([
      ['back', 'none', 1],
      ['middle', 'none', 1],
      ['front', 'none', 1],
    ]);
  });
});
