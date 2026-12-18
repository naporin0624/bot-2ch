import type { ThemedTokenWithVariants } from '@shikijs/types';
import type { ElementContent } from 'hast';
import { tokenColor } from './palette';

// Only the two colour variables reach the markup: font styles, token backgrounds and Shiki's own pre / code
// properties are dropped. The text is the token's content, so the block's text stays the source as written.

const NEWLINE: ElementContent = { type: 'text', value: '\n' };

const styleOf = (token: ThemedTokenWithVariants): string => {
  const light = tokenColor('light', token.variants['light']?.color);
  const dark = tokenColor('dark', token.variants['dark']?.color);
  return [light === undefined ? [] : [`--shiki-light:${light}`], dark === undefined ? [] : [`--shiki-dark:${dark}`]].flat().join(';');
};

const tokenToHast = (token: ThemedTokenWithVariants, tokenClass: string): ElementContent => {
  const text: ElementContent = { type: 'text', value: token.content };
  const style = styleOf(token);
  if (style === '') return text;
  return { type: 'element', tagName: 'span', properties: { className: [tokenClass], style }, children: [text] };
};

/** Shiki's dual-theme tokens as the children of a `code` element. */
export const tokensToHast = (lines: readonly (readonly ThemedTokenWithVariants[])[], tokenClass: string): ElementContent[] =>
  lines.flatMap((line, index) => [...(index === 0 ? [] : [NEWLINE]), ...line.map((token) => tokenToHast(token, tokenClass))]);
