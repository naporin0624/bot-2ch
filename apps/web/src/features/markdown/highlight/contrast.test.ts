import { botUiPreset } from '@bot-2ch/ui/preset';
import githubDark from '@shikijs/themes/github-dark';
import githubLight from '@shikijs/themes/github-light';
import type { ThemeRegistration } from '@shikijs/types';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast.fixture';
import { createCodeHighlighter } from './highlighter';
import { LANGUAGES } from './languages';
import { tokenColor } from './palette';
import { createPostShiki } from './shiki';

// Every colour a theme can give a token: its default foreground and each rule's foreground. Token backgrounds
// and font styles are never rendered, so these are the only colours that reach the page.
const emittable = (theme: ThemeRegistration): readonly string[] => {
  const ruleColors = (theme.tokenColors ?? []).flatMap((rule) => (typeof rule.settings.foreground === 'string' ? [rule.settings.foreground] : []));
  const foreground = theme.colors?.['editor.foreground'];
  return [...new Set([...(foreground === undefined ? [] : [foreground]), ...ruleColors].map((color) => color.toLowerCase()))];
};

type ColorGroup = { readonly [key: string]: { readonly value: string } | undefined };
const colors = botUiPreset.theme?.semanticTokens?.colors as unknown as { readonly bg: ColorGroup } | undefined;
const bg: ColorGroup = colors?.bg ?? {};
/** The code block's background (`pre` uses bg.subtle); the site is dark only. */
const DARK_BACKGROUND = bg['subtle']?.value ?? '';
/** The site has no light background yet, so the light palette is held to github-light's own (#ffffff). */
const LIGHT_BACKGROUND = '#ffffff';

const shiki = createPostShiki();
/** A bit of every kind of syntax the grammars colour: keywords, strings, comments, tags, numbers, diff and headings. */
const MIXED = 'const a: number = 1; // c\n# h\n<a b="c">d</a>\n+ x\n- y\n[t]\nk = "v" # c\nSELECT * FROM t; -- c\n**b** `c`\n$(echo "$x")';

describe('highlight palette contrast (WCAG 2.1 AA, 4.5:1)', () => {
  it('reads the backgrounds', () => {
    expect(DARK_BACKGROUND).toBe('oklch(0.150 0 0)');
    expect(githubLight.colors?.['editor.background']).toBe('#fff');
  });

  it.each([
    ['github-dark', githubDark, 'dark', DARK_BACKGROUND],
    ['github-light', githubLight, 'light', LIGHT_BACKGROUND],
  ] as const)('keeps every %s token colour readable', (_name, theme, variant, background) => {
    const colors = emittable(theme);
    expect(colors.length).toBeGreaterThan(10);
    const failing = colors.map((color) => tokenColor(variant, color) ?? color).filter((color) => contrast(color, background) < 4.5);
    expect(failing).toEqual([]);
  });

  it.each(LANGUAGES.map((language) => [language]))('emits only those colours for %s', (language) => {
    const tokens = createCodeHighlighter(shiki).highlight(MIXED, language) ?? [];
    const used = (variant: string) => new Set(tokens.flat().map((token) => token.variants[variant]?.color?.toLowerCase() ?? ''));
    expect([...used('dark')].filter((color) => !emittable(githubDark).includes(color))).toEqual([]);
    expect([...used('light')].filter((color) => !emittable(githubLight).includes(color))).toEqual([]);
  });

  it('measures like WCAG (white on black is 21:1)', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(contrast('oklch(1 0 0)', 'oklch(0 0 0)')).toBeCloseTo(21, 1);
  });
});
