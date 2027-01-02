import { cutAt, LINE_CHARS, lineOf } from '@bot-2ch/domain/cut-text';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { EXCERPT_CHARS } from '@bot-2ch/domain/limits';
import { toOneLine } from '@bot-2ch/domain/one-line';
import { queryWordsOf } from '@bot-2ch/domain/query-words';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { HitText, SearchRepository } from '../../repositories/ports';
import type { SearchHit, SearchInput, SearchPage } from '../types';
import { holdsWords, startAround } from './match-excerpt';

type Texts = Pick<SearchRepository, 'hitTexts'>;
type Show = (hit: SearchHit, found: HitText | undefined) => SearchHit;

const around = (text: string, words: readonly string[], width: number): string => cutAt(text, startAround(text, words, width), width);

/** The page with `show` applied to the hits that `wants` picks; their texts take one statement. */
const showWith = (search: Texts, page: SearchPage, wants: (hit: SearchHit) => boolean, show: Show): ResultAsync<SearchPage, StorageUnavailableError> => {
  const wanted = page.hits.filter(wants);
  if (wanted.length === 0) return okAsync(page);
  return search.hitTexts(wanted).map((texts) => {
    const shown = new Map(
      wanted.map((hit, index) => [
        hit,
        show(
          hit,
          texts.find((text) => text.hit === index),
        ),
      ]),
    );
    return { ...page, hits: page.hits.map((hit) => shown.get(hit) ?? hit) };
  });
};

/** The words change with the text: a quoted phrase may span a line break. */
const asLine = (words: readonly string[]): Show => {
  const sought = words.map(toOneLine);
  return (hit, found) =>
    found === undefined ? { ...hit, excerpt: lineOf(hit.excerpt) } : { ...hit, excerpt: around(toOneLine(found.text).trim(), sought, LINE_CHARS), author: found.author, createdAt: found.createdAt };
};

const centred =
  (words: readonly string[]): Show =>
  (hit, found) => {
    if (found === undefined) return hit;
    const start = startAround(found.text, words, EXCERPT_CHARS);
    return start === 0 ? hit : { ...hit, excerpt: cutAt(found.text, start, EXCERPT_CHARS) };
  };

/** None for a search by meaning: a hit need not hold them, and centring would go by its filler words. */
const wordsLookedFor = ({ query, mode }: SearchInput, { fallback }: SearchPage): readonly string[] => (mode === 'semantic' && fallback === undefined ? [] : queryWordsOf(query));

/** Runs once near-identical hits are folded: they fold by their stored excerpts, which this replaces. */
export const withDetail = (search: Texts, page: SearchPage, input: SearchInput): ResultAsync<SearchPage, StorageUnavailableError> => {
  const { detail } = input;
  if (detail === undefined) return okAsync(page);
  const words = wordsLookedFor(input, page);
  switch (detail) {
    case 'ids':
      return showWith(search, page, () => true, asLine(words));
    case 'concise':
      return showWith(search, page, (hit) => !holdsWords(hit.excerpt, words), centred(words));
    default: {
      const _exhaustive: never = detail;
      return _exhaustive;
    }
  }
};
