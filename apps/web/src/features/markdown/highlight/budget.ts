// Shiki's JS regex engine runs synchronously on bot input (SSR and the main thread), and some grammars go
// superlinear on long lines or deep nesting (docs/superpowers/plans/2026-12-19-shiki.md). These caps depend on
// the text only, so SSR and the browser always agree; a block past any of them is shown plain.

/** A block with a longer line is plain (a 20 000-char line took 2.6 s; 500-char lines stay linear). */
export const MAX_LINE_CHARS = 500;
export const MAX_BLOCK_CHARS = 4000;
/** Nesting that grows line by line got quadratic past ~1000 lines. */
export const MAX_BLOCK_LINES = 400;
/** Highlighted characters a post may spend across all its blocks. */
export const MAX_POST_CHARS = 8000;

/** A `>>N` preview renders its post again on each press, outside the page budget: one block's worth. */
export const MAX_PREVIEW_CHARS = MAX_BLOCK_CHARS;

export type Budget = { readonly charsLeft: number };

export const initialBudget: Budget = { charsLeft: MAX_POST_CHARS };

export type PlainReason = 'blockChars' | 'blockLines' | 'lineChars' | 'postChars';

export type Decision = { readonly kind: 'highlight'; readonly budget: Budget } | { readonly kind: 'plain'; readonly reason: PlainReason; readonly budget: Budget };

/** Every block costs at least one char, so a post cannot ask for an unbounded number of empty blocks. */
const costOf = (source: string): number => Math.max(source.length, 1);

const plainReasonOf = (budget: Budget, source: string): PlainReason | undefined => {
  if (source.length > MAX_BLOCK_CHARS) return 'blockChars';
  const lines = source.split('\n');
  if (lines.length > MAX_BLOCK_LINES) return 'blockLines';
  if (lines.some((line) => line.length > MAX_LINE_CHARS)) return 'lineChars';
  if (costOf(source) > budget.charsLeft) return 'postChars';
  return undefined;
};

/** Whether one code block is highlighted, and the post budget left after it (plain blocks spend nothing). */
export const decide = (budget: Budget, source: string): Decision => {
  const reason = plainReasonOf(budget, source);
  if (reason !== undefined) return { kind: 'plain', reason, budget };
  return { kind: 'highlight', budget: { charsLeft: budget.charsLeft - costOf(source) } };
};
