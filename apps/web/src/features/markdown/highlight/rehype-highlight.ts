import type { Element, ElementContent, Root, RootContent, Text } from 'hast';
import { type Budget, decide } from './budget';
import type { CodeHighlighter } from './highlighter';
import { languageOf } from './languages';
import { tokensToHast } from './tokens-to-hast';

// Runs after rehype-sanitize, so the sanitized tree is what gets highlighted and only the colour variables of
// tokensToHast are added. A `pre > code` block with an allowlisted language gets new children; its own
// properties (the sanitized `language-*` class) stay. One post budget is folded over the blocks in order.

/** `charsLeft`: the post's highlight allowance (MAX_POST_CHARS, or less where the page budget is running out). */
export type RehypeHighlightOptions = { readonly highlighter: CodeHighlighter; readonly tokenClass: string; readonly charsLeft: number };

type Walked<T> = { readonly node: T; readonly budget: Budget };

/** The block's text, or undefined when anything but text sits inside (fenced code holds text only). */
const sourceOf = (code: Element): string | undefined => {
  const texts = code.children.filter((child): child is Text => child.type === 'text');
  return texts.length === code.children.length ? texts.map((child) => child.value).join('') : undefined;
};

const highlightCode = (code: Element, budget: Budget, options: RehypeHighlightOptions): Walked<Element> => {
  const language = languageOf(code.properties['className']);
  const source = sourceOf(code);
  if (language === undefined || source === undefined) return { node: code, budget };
  const decision = decide(budget, source);
  if (decision.kind === 'plain') return { node: code, budget: decision.budget };
  const tokens = options.highlighter.highlight(source, language);
  if (tokens === undefined) return { node: code, budget: decision.budget };
  return { node: { ...code, children: tokensToHast(tokens, options.tokenClass) }, budget: decision.budget };
};

const walkChildren = <T extends RootContent | ElementContent>(children: readonly T[], budget: Budget, options: RehypeHighlightOptions, inPre: boolean): Walked<T[]> =>
  children.reduce<Walked<T[]>>(
    (acc, child) => {
      const walked = walk(child, acc.budget, options, inPre);
      return { node: [...acc.node, walked.node as T], budget: walked.budget };
    },
    { node: [], budget },
  );

const walk = (node: RootContent | ElementContent, budget: Budget, options: RehypeHighlightOptions, inPre: boolean): Walked<RootContent | ElementContent> => {
  if (node.type !== 'element') return { node, budget };
  if (inPre && node.tagName === 'code') return highlightCode(node, budget, options);
  const walked = walkChildren(node.children, budget, options, node.tagName === 'pre');
  return { node: { ...node, children: walked.node }, budget: walked.budget };
};

/** The rehype plugin (react-markdown `rehypePlugins`), `[rehypeHighlightCode, options]`. */
export const rehypeHighlightCode =
  (options: RehypeHighlightOptions) =>
  (tree: Root): Root => ({ ...tree, children: walkChildren(tree.children, { charsLeft: options.charsLeft }, options, false).node });
