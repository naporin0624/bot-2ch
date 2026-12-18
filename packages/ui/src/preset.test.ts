// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { botUiPreset } from './preset';

describe('botUiPreset', () => {
  it('has a unique name', () => {
    expect(botUiPreset.name).toBe('bot-2ch-ui');
  });

  it('keeps keyframes under extend', () => {
    expect(Object.keys(botUiPreset.theme?.extend?.keyframes ?? {})).toEqual(expect.arrayContaining(['marchingAnts', 'borderBlink', 'pulse']));
    expect(botUiPreset.theme?.keyframes).toBeUndefined();
  });

  it('ships the ring utility', () => {
    expect(botUiPreset.utilities?.extend?.ringInset?.className).toBe('ring-inset');
  });
});

// WCAG 2.1 contrast of oklch() colour tokens: OKLab -> linear sRGB (clamped) -> relative luminance.
const luminance = (oklch: string): number => {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(oklch);
  if (match === null) throw new Error(`not an oklch() token: ${oklch}`);
  const [l, c, h] = [Number(match[1]), Number(match[2]), (Number(match[3]) * Math.PI) / 180];
  const [a, b] = [c * Math.cos(h), c * Math.sin(h)];
  const cube = (v: number) => v ** 3;
  const L = cube(l + 0.3963377774 * a + 0.2158037573 * b);
  const M = cube(l - 0.1055613458 * a - 0.0638541728 * b);
  const S = cube(l - 0.0894841775 * a - 1.291485548 * b);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const red = clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S);
  const green = clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S);
  const blue = clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const contrast = (fg: string, bg: string): number => {
  const [x, y] = [luminance(fg), luminance(bg)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

type ColorGroup = { readonly [key: string]: { readonly value: string } | undefined };
const colors = botUiPreset.theme?.semanticTokens?.colors as unknown as { readonly bg: ColorGroup; readonly bbs: ColorGroup; readonly text: ColorGroup };
const value = (group: ColorGroup, key: string): string => group[key]?.value ?? '';

describe('BBS colour tokens', () => {
  const foregrounds = ['name', 'trip', 'quote', 'anchor', 'link', 'linkVisited', 'deleted'];
  const backgrounds = ['canvas', 'surface', 'elevated'];

  it('measures contrast like WCAG (white on black is 21:1, a grey step is not AA)', () => {
    expect(contrast('oklch(1 0 0)', 'oklch(0 0 0)')).toBeCloseTo(21, 1);
    expect(contrast(value(colors.bg, 'muted'), value(colors.bg, 'canvas'))).toBeLessThan(4.5);
  });

  it.each(foregrounds.flatMap((fg) => backgrounds.map((bg) => [fg, bg] as const)))('bbs.%s is AA on bg.%s', (fg, bg) => {
    expect(contrast(value(colors.bbs, fg), value(colors.bg, bg))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps text.primary AA on the anchor target background', () => {
    expect(contrast(value(colors.text, 'primary'), value(colors.bbs, 'targetBg'))).toBeGreaterThanOrEqual(4.5);
  });
});
