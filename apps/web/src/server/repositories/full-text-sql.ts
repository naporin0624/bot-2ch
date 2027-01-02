import { foldOf, foldPairsOf } from './case-fold';
import { fragment } from './sql';
import type { Fragment } from './sql';

/** The text posts_fts indexed for a post (its triggers use the same expression); the contentless index keeps no copy. */
export const INDEXED_TEXT = 'COALESCE(p.search_text, substr(p.body_inline, 1, 8192), p.excerpt)';

/** An FTS5 phrase: the whole query as one string, so operators in it are just text. */
export const phraseOf = (query: string): string => `"${query.replaceAll('"', '""')}"`;

/** The characters the index needs to know a word. */
const TRIGRAM_CHARS = 3;

/** A query too short for a trigram stays as it is, which the index finds nowhere. */
const trigramListOf = (query: string): readonly string[] => {
  const chars = Array.from(query);
  const trigrams = chars.slice(2).map((_, start) => chars.slice(start, start + 3).join(''));
  return trigrams.length === 0 ? [query] : [...new Set(trigrams)];
};

/**
 * The posts that hold every three characters of the query, somewhere: an index without positions knows no
 * phrases. `holdsText` tells the ones that hold the query itself.
 */
export const trigramsOf = (query: string): string => trigramListOf(query).map(phraseOf).join(' AND ');

const charsOf = (text: string): number => Array.from(text).length;

const shortFirst = (words: readonly string[]): readonly string[] => words.toSorted((a, b) => charsOf(a) - charsOf(b));

/** D1 binds 100 values: a word takes five (four to score it), and every filter, a cursor and the limits up to 22. */
const MAX_CHECKED_WORDS = 12;

/**
 * The words (or their LIKE patterns) to look for in the text itself, the short ones first: the index does not know
 * them. The words past the limit only let more through, never a hit out; MATCH asks for the trigrams of every long one.
 */
export const checkedWordsOf = (words: readonly string[]): readonly string[] => shortFirst(words).slice(0, MAX_CHECKED_WORDS);

const isIndexed = (word: string): boolean => charsOf(word) >= TRIGRAM_CHARS;

/** The MATCH that finds the candidates: the trigrams of every word that has any. Without one it finds nothing. */
export const matchOf = (words: readonly string[]): string => {
  const indexed = words.filter(isIndexed);
  return (indexed.length === 0 ? words : indexed).map(trigramsOf).join(' AND ');
};

/** D1 nests an expression at most 100 deep, and each replace() is one level. */
const MAX_REPLACES = 50;

/** The longest start of the query whose letters stay within MAX_REPLACES: a check of less lets more through, never a hit out. */
const checkedPartOf = (query: string): string => {
  const chars = Array.from(query);
  const fits = (length: number): boolean => foldPairsOf(chars.slice(0, length).join('')).length <= MAX_REPLACES;
  return chars.slice(0, chars.findLastIndex((_, index) => fits(index + 1)) + 1).join('');
};

/** The text with the letters of `letters` as the index folds them. They are not bound: D1 takes 100 values. */
const foldedFor = (text: string, letters: string): string => `lower(${foldPairsOf(letters).reduce((sql, { from, to }) => `replace(${sql}, '${from}', '${to}')`, text)})`;

const hasNUL = (text: string): string => `instr(${text}, char(0)) > 0`;

/** Whether the text holds the query as the index compares them, or a NUL, which the index skips. */
const readsText = (text: string, query: string): Fragment => {
  const part = checkedPartOf(query);
  return fragment(`(instr(${foldedFor(text, part)}, ?) > 0 OR ${hasNUL(text)})`, foldOf(part));
};

/** What is left to check of a post `trigramsOf` finds: nothing for a single trigram. */
export const holdsText = (text: string, query: string): Fragment | undefined => (charsOf(query) === TRIGRAM_CHARS ? undefined : readsText(text, query));

/** The words of a query, and the text every URL its filter lets through contains. */
export type Wanted = { readonly words: readonly string[]; readonly inURL: readonly string[] };

const checkedOf = ({ words, inURL }: Wanted): readonly string[] => [...checkedWordsOf(words), ...inURL];

/** The candidates the index named, checked in their text. */
export const checksOfNamed = (text: string, wanted: Wanted): readonly (Fragment | undefined)[] => checkedOf(wanted).map((word) => holdsText(text, word));

/** The words past the limit that the index knows, all in one bound value. */
const restOf = ({ words }: Wanted): readonly string[] => shortFirst(words).slice(MAX_CHECKED_WORDS).filter(isIndexed);

const readsRest = (text: string, rest: readonly string[]): Fragment | undefined =>
  rest.length === 0 ? undefined : fragment(`(${hasNUL(text)} OR NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(${foldedFor(text, rest.join(''))}, value) = 0))`, JSON.stringify(rest.map(foldOf)));

/** Whether D1 can nest the replaced letters of a check of the whole text. */
const isWhole = (letters: string): boolean => checkedPartOf(letters) === letters;

/**
 * The same hits among posts that something else named (`p`), by their text. The index is asked about a post only when
 * its text cannot tell, and last: FTS5 starts the whole expression anew for each, which rows_read does not show.
 */
export const checksOfOthers = (text: string, wanted: Wanted): readonly (Fragment | undefined)[] => {
  const rest = restOf(wanted);
  const isTold = [...checkedOf(wanted), rest.join('')].every(isWhole);
  const asked = fragment('EXISTS (SELECT 1 FROM posts_fts WHERE posts_fts MATCH ? AND rowid = p.seq) = 1', matchOf([...wanted.words, ...wanted.inURL]));
  return [...checkedOf(wanted).map((word) => readsText(text, word)), ...(isTold ? [readsRest(text, rest), { ...asked, sql: `(NOT ${hasNUL(text)} OR ${asked.sql})` }] : [asked])];
};
