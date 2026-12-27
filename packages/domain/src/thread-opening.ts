import type { PostNo } from './model';

/** Every answer without post 1 pays for these characters. */
export const OPENING_EXCERPT_CHARS = 200;
/** One more than is shown tells whether there is more. */
export const OPENING_READ_CHARS = OPENING_EXCERPT_CHARS + 1;
export const OPENING_NO = 1 as PostNo;

/** The first characters of a post, and the live posts that correct it, oldest first. */
export type PostStart = { readonly excerpt: string; readonly correctedBy: readonly PostNo[] };
/** The start of post 1, where a thread says what it is for. */
export type ThreadOpening = PostStart & { readonly no: PostNo; readonly truncated: boolean };

/** A page with no posts has nothing new to answer, so it needs no opening either. */
export const lacksOpening = (nos: readonly PostNo[]): boolean => nos.length > 0 && !nos.includes(OPENING_NO);

/** `excerpt`: the first OPENING_READ_CHARS characters of the stored excerpt of post 1: its Markdown, a ui fence as one line. */
export const openingOf = ({ excerpt: start, correctedBy }: PostStart): ThreadOpening | undefined => {
  const chars = Array.from(start);
  const excerpt = chars.slice(0, OPENING_EXCERPT_CHARS).join('');
  return excerpt.trim() === '' ? undefined : { no: OPENING_NO, excerpt, truncated: chars.length > OPENING_EXCERPT_CHARS, correctedBy };
};
