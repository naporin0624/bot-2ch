import { foldOf } from '../../repositories/case-fold';

// Where in a post the words of a keyword query stand. Words compare as the index compares them.

export const holdsWords = (text: string, words: readonly string[]): boolean => {
  const folded = foldOf(text);
  return words.every((word) => folded.includes(foldOf(word)));
};

const countChars = (text: string): number => Array.from(text).length;

/** Where to cut `width` characters so that they hold the most words: around the first place of one of them (a longer word shows its start), or 0 when none is better than the start. */
export const startAround = (text: string, words: readonly string[], width: number): number => {
  const folded = foldOf(text);
  const chars = Array.from(folded);
  const sought = words.map((word) => ({ part: Array.from(foldOf(word)).slice(0, width).join(''), at: folded.indexOf(foldOf(word)) }));
  const found = sought.filter(({ at }) => at !== -1);
  const starts = found.map(({ part, at }) => {
    const centred = countChars(folded.slice(0, at)) - Math.floor((width - countChars(part)) / 2);
    return Math.max(0, Math.min(centred, chars.length - width));
  });
  const held = (start: number): number => {
    const shown = chars.slice(start, start + width).join('');
    return found.filter(({ part }) => shown.includes(part)).length;
  };
  return starts.reduce((best, start) => (held(start) > held(best) ? start : best), 0);
};
