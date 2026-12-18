import { codeToTokensWithThemes } from '@shikijs/core';
import type { ShikiPrimitive, ThemedTokenWithVariants } from '@shikijs/types';
import { MAX_LINE_CHARS } from './budget';
import type { Language } from './languages';
import { SHIKI_THEMES } from './shiki';

export type CodeTokens = readonly (readonly ThemedTokenWithVariants[])[];

export type Tokenize = typeof codeToTokensWithThemes;

export interface CodeHighlighter {
  /** Dual-theme tokens for one block, or undefined when Shiki fails on it (the block stays plain). */
  highlight(source: string, language: Language): CodeTokens | undefined;
}

// No time limit: a time cut-off could fire in the browser and not in SSR (and the Workers clock does not move
// during synchronous CPU), so the caps in budget.ts bound the work instead. Shiki skips lines at >= its limit.
const OPTIONS = { themes: SHIKI_THEMES, tokenizeMaxLineLength: MAX_LINE_CHARS + 1, tokenizeTimeLimit: 0 } as const;

export class FallbackRefusedError extends Error {
  override readonly name = 'FallbackRefusedError';
}

// Shiki's merged tokenizer stops at fixed stack-depth and scope caps (text only, so SSR and hydration agree) and
// then tokenizes once per theme, which goes quadratic in the nesting depth. That fallback is refused: plain.
export const refuseFallback = (): never => {
  throw new FallbackRefusedError('the merged dual-theme tokenizer gave up on this block');
};

export const createCodeHighlighter = (shiki: ShikiPrimitive, tokenize: Tokenize = codeToTokensWithThemes): CodeHighlighter => ({
  highlight: (source, language) => {
    try {
      return tokenize(shiki, source, { lang: language, ...OPTIONS }, refuseFallback);
    } catch {
      return undefined;
    }
  },
});
