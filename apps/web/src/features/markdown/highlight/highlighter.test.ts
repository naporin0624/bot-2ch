import type { HighlighterCore, ThemedTokenWithVariants } from '@shikijs/types';
import { describe, expect, it, vi } from 'vitest';
import { MAX_LINE_CHARS } from './budget';
import { createCodeHighlighter } from './highlighter';
import { LANGUAGES, type Language } from './languages';
import { createPostShiki } from './shiki';

const highlighter = createCodeHighlighter(createPostShiki());

const SAMPLES: Readonly<Record<Language, string>> = {
  typescript: 'const a: number = 1;',
  tsx: 'const A = () => <div className="a">{1}</div>;',
  javascript: 'function f(a) { return "x" + a; }',
  jsx: 'const A = () => <a href="#">x</a>;',
  json: '{ "a": [1, true, null] }',
  shellscript: 'echo "$HOME" | grep -v x # c',
  python: 'def f(a):\n    return f"{a}"  # c',
  go: 'package main\nfunc main() { fmt.Println("x") }',
  rust: 'fn main() { let a: u8 = 1; println!("{}", a); }',
  html: '<a href="x" onclick="f()">y</a><style>a{color:red}</style>',
  css: '.a > b { color: #fff; margin: 0 auto; }',
  sql: "SELECT a FROM t WHERE b = 'x' -- c",
  yaml: 'a: 1\nb: [x, "y"] # c',
  toml: '[a]\nb = "c" # d',
  diff: '--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y',
  markdown: '# Title\n\n**bold** `code` [l](https://x)',
};

const textOf = (lines: readonly (readonly ThemedTokenWithVariants[])[]): string => lines.map((line) => line.map((token) => token.content).join('')).join('\n');
const colorsOf = (lines: readonly (readonly ThemedTokenWithVariants[])[], variant: string): ReadonlySet<string | undefined> => new Set(lines.flat().map((token) => token.variants[variant]?.color));

describe('createCodeHighlighter (real Shiki, JS regex engine)', () => {
  it.each(LANGUAGES.map((language) => [language]))('highlights %s in more than one colour, keeping the text', (language) => {
    const tokens = highlighter.highlight(SAMPLES[language], language);
    expect(tokens).toBeDefined();
    expect(textOf(tokens ?? [])).toBe(SAMPLES[language]);
    expect(colorsOf(tokens ?? [], 'dark').size).toBeGreaterThan(1);
    expect(colorsOf(tokens ?? [], 'light').size).toBeGreaterThan(1);
  });

  it('gives the same tokens every time (no time-dependent output)', () => {
    expect(highlighter.highlight(SAMPLES.tsx, 'tsx')).toEqual(highlighter.highlight(SAMPLES.tsx, 'tsx'));
  });
});

describe('createCodeHighlighter (fake Shiki)', () => {
  const tokens: ThemedTokenWithVariants[][] = [[{ content: 'a', offset: 0, variants: {} }]];

  it('asks for both themes, the language, and the line cap with no time limit', () => {
    const codeToTokensWithThemes = vi.fn<HighlighterCore['codeToTokensWithThemes']>(() => tokens);
    expect(createCodeHighlighter({ codeToTokensWithThemes }).highlight('a', 'python')).toBe(tokens);
    expect(codeToTokensWithThemes).toHaveBeenCalledWith('a', {
      lang: 'python',
      themes: { light: 'github-light', dark: 'github-dark' },
      tokenizeMaxLineLength: MAX_LINE_CHARS + 1,
      tokenizeTimeLimit: 0,
    });
  });

  it('gives nothing when Shiki throws (e.g. a stack overflow on a pathological line)', () => {
    const codeToTokensWithThemes = vi.fn<HighlighterCore['codeToTokensWithThemes']>(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    expect(createCodeHighlighter({ codeToTokensWithThemes }).highlight('a', 'python')).toBeUndefined();
  });
});
