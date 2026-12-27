import type { PostNo, ThreadID } from './model';

// A post as the texts the model reads, and the ids of their vectors. A body and a thread title never change, so neither
// do these; a board title would, when a thread moves.

/** As much of a post as keyword search reads. */
export const EMBED_TEXT_CHARS = 8192;
export const CHUNK_CHARS = 1024;
export const MAX_CHUNKS = 8;
/** A chunk ends at a line or sentence end when there is one this near its limit. */
const BREAK_WITHIN = 256;
const BREAKS: ReadonlySet<string> = new Set(['\n', '。', '！', '？']);

const cutAt = (chars: readonly string[]): number => {
  if (chars.length <= CHUNK_CHARS) return chars.length;
  const lastBreak = chars.slice(0, CHUNK_CHARS).findLastIndex((char) => BREAKS.has(char));
  return lastBreak >= CHUNK_CHARS - BREAK_WITHIN ? lastBreak + 1 : CHUNK_CHARS;
};

const split = (chars: readonly string[]): readonly string[] => {
  if (chars.length === 0) return [];
  const cut = cutAt(chars);
  return [chars.slice(0, cut).join('').trim(), ...split(chars.slice(cut))];
};

/** The body in pieces, in order; none for a blank text. */
export const chunksOf = (text: string): readonly string[] =>
  split(Array.from(text).slice(0, EMBED_TEXT_CHARS))
    .filter((chunk) => chunk !== '')
    .slice(0, MAX_CHUNKS);

/** The texts to embed, in order. A short reply says what it is about only in the title of its thread. */
export const embeddedTextsOf = ({ title, text }: { readonly title: string; readonly text: string }): readonly string[] => chunksOf(text).map((chunk) => `${title}\n${chunk}`);

export type EmbeddedPost = { readonly threadID: ThreadID; readonly no: PostNo };

/** At most 33 bytes; Vectorize takes 64. */
export const vectorIDOf = ({ threadID, no }: EmbeddedPost, chunk: number): string => `${threadID}:${no}:${chunk}`;

/** Every id a post can have, for a removal that does not know how many chunks there were. */
export const allVectorIDsOf = (post: EmbeddedPost): readonly string[] => Array.from({ length: MAX_CHUNKS }, (_, chunk) => vectorIDOf(post, chunk));

const VECTOR_ID = /^([0-9A-Z]{26}):([1-9][0-9]{0,3}):[0-9]$/;

export const postOfVectorID = (id: string): EmbeddedPost | undefined => {
  const [, threadID, no] = VECTOR_ID.exec(id) ?? [];
  return threadID === undefined ? undefined : { threadID: threadID as ThreadID, no: Number(no) as PostNo };
};
