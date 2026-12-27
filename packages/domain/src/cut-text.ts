import { toOneLine } from './one-line';

/** `…` stands where the text goes on. Counts characters, not UTF-16 units. */
export const cutAt = (text: string, start: number, width: number): string => {
  const chars = Array.from(text);
  return `${start > 0 ? '…' : ''}${chars.slice(start, start + width).join('')}${start + width < chars.length ? '…' : ''}`;
};

/** What a list without bodies shows of a post. */
export const LINE_CHARS = 80;

/** The start of a text as one line. */
export const lineOf = (text: string): string => cutAt(toOneLine(text).trim(), 0, LINE_CHARS);
