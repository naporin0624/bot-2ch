import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript';
import type { RegexEngine, ShikiPrimitive, ThemedTokenWithVariants } from '@shikijs/types';
import { describe, expect, it, vi } from 'vitest';
import { MAX_LINE_CHARS, decide, initialBudget } from './budget';
import { FallbackRefusedError, type Tokenize, createCodeHighlighter, refuseFallback } from './highlighter';
import { LANGUAGES, type Language } from './languages';
import { ENGINE_OPTIONS, createPostShiki } from './shiki';

/** The post engine, counting scanner calls: the work a block costs, independent of the clock. */
const countingEngine = (): RegexEngine & { readonly calls: () => number } => {
  const engine = createJavaScriptRegexEngine(ENGINE_OPTIONS);
  let calls = 0;
  return {
    createString: (source) => engine.createString(source),
    createScanner: (patterns) => {
      const scanner = engine.createScanner(patterns);
      return {
        findNextMatchSync: (string, start, options) => {
          calls += 1;
          return scanner.findNextMatchSync(string, start, options);
        },
      };
    },
    calls: () => calls,
  };
};

const engine = countingEngine();
const highlighter = createCodeHighlighter(createPostShiki(engine));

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
  wgsl: '@fragment\nfn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n  return vec4<f32>(uv, 0.5, 1.0);\n}\n',
  glsl: '#version 300 es\nprecision highp float;\nin vec2 uv;\nout vec4 color;\nvoid main() {\n  color = vec4(uv, 0.5, 1.0);\n}\n',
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

  // Shiki's merged dual-theme tokenizer gives up past its stack-depth and scope caps and then tokenizes once per
  // theme, matching theme rules against the whole scope stack on every push. Within the text caps that took 1-2 s.
  it.each([
    ['`"', 50],
    ['$("', 50],
    ['"`$(', 30],
  ])('leaves a nesting block of %j (width %i) plain within bounded work, instead of the per-theme fallback', (unit, width) => {
    const line = unit.repeat(width).slice(0, width);
    const source = Array.from({ length: Math.floor(4000 / (width + 1)) }, () => line).join('\n');
    expect(decide(initialBudget, source).kind).toBe('highlight');
    const before = engine.calls();
    expect(highlighter.highlight(source, 'shellscript')).toBeUndefined();
    expect(engine.calls() - before).toBeLessThan(3000);
  });
});

describe('createCodeHighlighter (fake Shiki)', () => {
  const tokens: ThemedTokenWithVariants[][] = [[{ content: 'a', offset: 0, variants: {} }]];
  const shiki = {} as ShikiPrimitive;

  it('asks for both themes, the language, and the line cap with no time limit', () => {
    const tokenize = vi.fn<Tokenize>(() => tokens);
    expect(createCodeHighlighter(shiki, tokenize).highlight('a', 'python')).toBe(tokens);
    expect(tokenize).toHaveBeenCalledWith(
      shiki,
      'a',
      { lang: 'python', themes: { light: 'github-light', dark: 'github-dark' }, tokenizeMaxLineLength: MAX_LINE_CHARS + 1, tokenizeTimeLimit: 0 },
      expect.any(Function),
    );
  });

  it('refuses the per-theme fallback: the block is plain when the merged tokenizer gives up', () => {
    const tokenize = vi.fn<Tokenize>((primitive, code, options, fallback) => (fallback ?? (() => tokens))(primitive, code, { ...options, theme: 'github-dark' }) as never);
    expect(createCodeHighlighter(shiki, tokenize).highlight('a', 'python')).toBeUndefined();
  });

  it('refuses with a named error that says why', () => {
    expect(() => refuseFallback()).toThrow(FallbackRefusedError);
    expect(() => refuseFallback()).toThrow('the merged dual-theme tokenizer gave up on this block');
    expect(new FallbackRefusedError().name).toBe('FallbackRefusedError');
  });

  it('gives nothing when Shiki throws (e.g. a stack overflow on a pathological line)', () => {
    const tokenize = vi.fn<Tokenize>(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    expect(createCodeHighlighter(shiki, tokenize).highlight('a', 'python')).toBeUndefined();
  });
});
