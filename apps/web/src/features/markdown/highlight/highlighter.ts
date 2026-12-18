import type { HighlighterCore, ThemedTokenWithVariants } from '@shikijs/types';
import { MAX_LINE_CHARS } from './budget';
import type { Language } from './languages';
import { SHIKI_THEMES } from './shiki';

export type CodeTokens = readonly (readonly ThemedTokenWithVariants[])[];

export interface CodeHighlighter {
  /** Dual-theme tokens for one block, or undefined when Shiki fails on it (the block stays plain). */
  highlight(source: string, language: Language): CodeTokens | undefined;
}

// No time limit: a time cut-off could fire in the browser and not in SSR (and the Workers clock does not move
// during synchronous CPU), so the caps in budget.ts bound the work instead. Shiki skips lines at >= its limit.
const OPTIONS = { themes: SHIKI_THEMES, tokenizeMaxLineLength: MAX_LINE_CHARS + 1, tokenizeTimeLimit: 0 } as const;

export const createCodeHighlighter = (shiki: Pick<HighlighterCore, 'codeToTokensWithThemes'>): CodeHighlighter => ({
  highlight: (source, language) => {
    try {
      return shiki.codeToTokensWithThemes(source, { lang: language, ...OPTIONS });
    } catch {
      return undefined;
    }
  },
});
