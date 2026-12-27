import type { BoardSlug, Trip } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLatestRepository } from '../../src/server/repositories/latest';
import { createPostRepository } from '../../src/server/repositories/posts';
import type { SearchFilter } from '../../src/server/repositories/ports';
import { createSearchRepository } from '../../src/server/repositories/search';
import { ALICE, resetDB, seedBoard, seedThread, THREAD } from './seed';

// The full-text queries on D1, which has limits of its own (the depth of an expression,
// the values a statement binds) that Node's SQLite does not.

const LETTERS = 'абвгдежзийклмнопрстуфхцчшщъыьэюяαβγδεζηθικλμνξοπρστυφχψω';
const TEXTS = ['the station', 'a stat, an action, a ratio', 'ＣＡＦÉ ａｕ ｌａｉｔ', LETTERS.toUpperCase(), 'say "hello" OR bye'];

beforeEach(async () => {
  const db = await resetDB();
  await seedBoard();
  await seedThread(THREAD);
  const posts = createPostRepository(db);
  for (const text of TEXTS)
    (
      await posts.append(THREAD, {
        principal: ALICE,
        author: { name: 'a', trip: null },
        body: { kind: 'inline', text },
        bodyChars: text.length,
        textChars: text.length,
        searchText: null,
        excerpt: text,
        replyTo: [],
        corrects: [],
        mentions: [],
        attachmentIDs: [],
        now: 1,
      })
    )._unsafeUnwrap();
  repositories = { search: createSearchRepository(db), latest: createLatestRepository(db) };
});

let repositories: { readonly search: ReturnType<typeof createSearchRepository>; readonly latest: ReturnType<typeof createLatestRepository> };

const ALL_FILTERS: SearchFilter = {
  board: 'news' as BoardSlug,
  threadID: THREAD,
  trip: 'AbCdEfGh_-' as Trip,
  authorName: 'a',
  from: 1,
  to: 9,
  hasAttachment: true,
  url: { kind: 'domain', domain: 'example.com' },
  excludeBoards: Array.from({ length: 8 }, (_, index) => `board-${index}` as BoardSlug),
  excludeTrips: Array.from({ length: 8 }, (_, index) => `zzzzzzzzz${index}` as Trip),
};

/** Twelve words that each need their letters replaced, all in the post of LETTERS. */
const FOLDED = Array.from({ length: 12 }, (_, index) => LETTERS.slice(3 * index, 3 * index + 15));
/** Two words with more letters to replace than one check nests. */
const DEEP = [LETTERS, Array.from(LETTERS).toReversed().join('')];

describe('a query of several words on D1', () => {
  const page = { limit: 10, window: 1000, checked: 2000, walked: 2000 } as const;
  /** 200 characters hold no more than these: many words, most letters in two cases, one word past 50 of them. */
  const MOST = [LETTERS, ...Array.from({ length: 40 }, (_, index) => `щ${LETTERS[index]}ю`)];

  it.each([
    [['ratio', 'a', 'stat'], [2]],
    [['ａｕ', 'ｃａｆé'], [3]],
    [['OR bye', 'say'], [5]],
    [['station', 'zz'], []],
    [FOLDED, [4]],
  ])('finds for %j the posts %j', async (words, expected) => {
    const { search, latest } = repositories;

    expect((await search.fullText({ words }, {}, { ...page, sort: 'new' }))._unsafeUnwrap().rows.map(({ no }) => no)).toEqual(expected);
    expect((await search.fullText({ words }, {}, { ...page, sort: 'relevance' }))._unsafeUnwrap().rows.map(({ no }) => no)).toEqual(expected);
    expect((await latest.latest({ text: { kind: 'fullText', words } }, undefined, 10, 2000))._unsafeUnwrap().rows.map(({ no }) => no)).toEqual(expected);
  });

  const AFTER = [
    { sort: 'new', after: { kind: 'seq', seq: 9 } },
    { sort: 'relevance', after: { kind: 'score', score: 9, seq: 9, ceiling: 9 } },
  ] as const;

  it.each(
    AFTER.flatMap((place) => [
      { ...place, name: 'many words', words: MOST },
      { ...place, name: '12 words to fold', words: FOLDED },
      { ...place, name: 'two words of many letters', words: DEEP },
    ]),
  )('stays within the values and the depth of a statement by $sort with every filter: $name', async ({ sort, after, words }) => {
    const { search, latest } = repositories;

    expect((await search.fullText({ words }, ALL_FILTERS, { ...page, sort, after })).map(({ rows }) => rows)).toEqual(ok([]));
    expect(await search.fullTextStart({ words }, ALL_FILTERS, 1000)).toEqual(ok(null));
    expect(await latest.latest({ board: ALL_FILTERS.board, trip: ALL_FILTERS.trip, text: { kind: 'fullText', words } }, 9, 10, 2000)).toEqual(ok({ rows: [], stopped: null }));
  });

  it('stays within them where the walk looks for its stop too', async () => {
    const { search, latest } = repositories;
    const filter = { ...ALL_FILTERS, threadID: undefined, trip: undefined };

    for (const sort of ['new', 'old'] as const) {
      const found = await search.fullText({ words: FOLDED }, filter, { ...page, sort, after: { kind: 'seq', seq: 3 } });
      expect(found.map(({ rows }) => rows)).toEqual(ok([]));
    }
    expect((await latest.latest({ board: ALL_FILTERS.board, text: { kind: 'fullText', words: FOLDED } }, 9, 10, 2000)).isOk()).toBe(true);
  });

  it.each(AFTER)('stays within the values of a statement by $sort for many short words', async ({ sort, after }) => {
    const words = Array.from({ length: 60 }, (_, index) => `щ${LETTERS[index] ?? index}`);
    const match = { words, patterns: words.map((word) => `%${word}%`), since: 1, newest: 6000 };

    expect((await repositories.search.substring(match, ALL_FILTERS, { ...page, sort, after })).map(({ rows }) => rows)).toEqual(ok([]));
  });
});

describe('a full-text query without positions on D1', () => {
  it.each([
    ['station', [1]],
    ['ｃａｆé', [3]],
    [LETTERS, [4]],
    ['a'.repeat(200), []],
    ['"hello" OR', [5]],
  ])('finds %s in posts %j', async (needle, expected) => {
    const page = { limit: 10, window: 1000, checked: 2000 } as const;
    const { search, latest } = repositories;

    expect((await search.fullText({ words: [needle] }, {}, { ...page, sort: 'new' }))._unsafeUnwrap().rows.map(({ no }) => no)).toEqual(expected);
    expect((await search.fullText({ words: [needle] }, {}, { ...page, sort: 'relevance' }))._unsafeUnwrap().rows.map(({ no }) => no)).toEqual(expected);
    expect((await latest.latest({ text: { kind: 'fullText', words: [needle] } }, undefined, 10, 2000))._unsafeUnwrap().rows.map(({ no }) => no)).toEqual(expected);
  });
});
