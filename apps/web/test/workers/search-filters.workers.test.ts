import type { BoardSlug, ThreadID, Trip } from '@bot-2ch/domain/model';
import { env } from 'cloudflare:workers';
import type { SearchSort } from '@bot-2ch/domain/read-params';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBoardRepository } from '../../src/server/repositories/boards';
import { createDB, prepare } from '../../src/server/repositories/d1';
import type { NewPost, SearchFilter } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createSearchRepository } from '../../src/server/repositories/search';
import { candidateStartSQL, fullTextSource, scanStartSQL, searchSQL, substringSource } from '../../src/server/repositories/search-sql';
import type { Fragment } from '../../src/server/repositories/sql';
import { createSearchService } from '../../src/server/services/search';
import { SHORT_QUERY_WINDOW_MS } from '../../src/server/services/search/keyword';
import type { SearchInput, SearchPage, SearchService } from '../../src/server/services/types';
import { ALICE, OTHER_THREAD, resetDB, seedAttachment, seedBoard, seedThread, THREAD } from './seed';

// The search filters on D1: every sort pages through exactly the posts a filter keeps, on the FTS and the LIKE path.

const TRIP = 'AbCdEfGh_-' as Trip;
const MISC = 'misc' as BoardSlug;
const LONGEST_NAME = '名'.repeat(64);
/** Three short-query windows before now, so only a date range reaches these posts with a short query. */
const START = 1_600_000_000_000;
const NOW = START + 3 * SHORT_QUERY_WINDOW_MS;

type Row = { readonly thread: ThreadID; readonly text: string; readonly name?: string; readonly trip?: Trip; readonly attachment?: string };

/** Longer than the 50 bytes D1 takes in a LIKE or GLOB pattern. */
const LONG_DOMAIN = `${'a'.repeat(63)}.${'b'.repeat(63)}.example.com`;

const ROWS: readonly Row[] = [
  { thread: THREAD, text: '猫のcat一匹 https://example.comを見て', attachment: '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' },
  { thread: OTHER_THREAD, text: '猫のcat cat二匹', name: LONGEST_NAME, trip: TRIP, attachment: '01JFZ8Y3X5K7M9N0P1Q2R3S4A2' },
  { thread: THREAD, text: '猫のcat三匹 https://example.com.evil.example/ https://evil-example.com https://example.com@evil.example', name: LONGEST_NAME },
  { thread: OTHER_THREAD, text: '犬だけ', name: LONGEST_NAME },
  { thread: THREAD, text: `猫のcat cat cat五匹 (https://www.${LONG_DOMAIN}:8080/x)`, trip: TRIP, attachment: '01JFZ8Y3X5K7M9N0P1Q2R3S4A5' },
  { thread: OTHER_THREAD, text: '猫のcat六匹 \\\\u0001\\\\"example.com http:// https://日本語.jp' },
];

const newPost = ({ text, name = 'a', trip, attachment }: Row, now: number): NewPost => ({
  principal: ALICE,
  author: { name, trip: trip ?? null },
  body: { kind: 'inline', text },
  bodyChars: text.length,
  textChars: text.length,
  searchText: null,
  excerpt: text,
  replyTo: [],
  corrects: [],
  mentions: [],
  attachmentIDs: (attachment === undefined ? [] : [attachment]) as unknown as NewPost['attachmentIDs'],
  now,
});

let service: SearchService;

beforeEach(async () => {
  const db = await resetDB();
  const posts = createPostRepository(db);
  service = createSearchService({ boards: createBoardRepository(db), search: createSearchRepository(db), index: undefined, now: () => NOW });
  await seedBoard();
  await seedBoard(MISC);
  await seedThread(THREAD);
  await seedThread(OTHER_THREAD, { board: MISC });
  // Post n (from 1) is written at START + n.
  for (const [index, row] of ROWS.entries()) {
    if (row.attachment !== undefined) await seedAttachment(row.attachment);
    (await posts.append(row.thread, newPost(row, START + index + 1)))._unsafeUnwrap();
  }
});

/** The number of a post in ROWS, from 1. */
const indexOf = (hit: SearchPage['hits'][number]): number => ROWS.findIndex((row) => row.text === hit.excerpt) + 1;

const allPages = async (input: SearchInput): Promise<readonly number[]> => {
  const { hits, nextCursor } = (await service.search({ ...input, limit: 1 }))._unsafeUnwrap();
  const found = hits.map(indexOf);
  return nextCursor === null ? found : [...found, ...(await allPages({ ...input, cursor: nextCursor }))];
};

const orderOf = (kept: readonly number[], sort: SearchSort, seen: readonly number[]): readonly number[] => {
  switch (sort) {
    case 'old':
      return kept;
    case 'new':
      return kept.toReversed();
    case 'relevance':
      return kept.toSorted((a, b) => seen.indexOf(a) - seen.indexOf(b));
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

const FILTERS: readonly (readonly [Partial<SearchInput>, readonly number[]])[] = [
  [{ from: START + 2 }, [2, 3, 5, 6]],
  [{ to: START + 5 }, [1, 2, 3]],
  [{ from: START + 2, to: START + 5 }, [2, 3]],
  [{ from: START, authorName: LONGEST_NAME }, [2, 3]],
  [{ from: START, authorName: LONGEST_NAME, trip: TRIP }, [2]],
  [{ from: START, hasAttachment: true }, [1, 2, 5]],
  [{ from: START, hasAttachment: true, threadID: THREAD }, [1, 5]],
  [{ from: START, to: START + 5, board: MISC, trip: TRIP, authorName: LONGEST_NAME, hasAttachment: true }, [2]],
  [{ from: START, url: { kind: 'any' } }, [1, 3, 5, 6]],
  [{ from: START, url: { kind: 'domain', domain: 'example.com' } }, [1, 5]],
  [{ from: START, url: { kind: 'domain', domain: LONG_DOMAIN } }, [5]],
  [{ from: START, excludeBoards: [MISC] }, [1, 3, 5]],
  [{ from: START, excludeTrips: [TRIP] }, [1, 3, 6]],
  [{ from: START, excludeBoards: [MISC], excludeTrips: [TRIP] }, [1, 3]],
  [{ from: START, to: START + 5, url: { kind: 'domain', domain: 'example.com' }, threadID: THREAD, hasAttachment: true }, [1]],
];

describe.each(['cat', '猫'])('search for %s with filters on D1', (query) => {
  it.each(FILTERS.flatMap(([filter, kept]) => (['relevance', 'new', 'old'] as const).map((sort) => ({ filter, kept, sort }))))(
    'pages $sort through $kept for $filter',
    async ({ filter, kept, sort }) => {
      const seen = await allPages({ query, sort, ...filter });

      expect(seen).toEqual(orderOf(kept, sort, seen));
      expect(seen).toHaveLength(kept.length);
    },
  );
});

describe('search plans on D1', () => {
  const plan = async ({ sql, binds }: Fragment): Promise<string> => (await prepare(env.DB, `EXPLAIN QUERY PLAN ${sql}`, binds).all<{ detail: string }>()).results.map((row) => row.detail).join('\n');
  const page = { sort: 'new', limit: 3, window: 1000, checked: 2000 } as const;
  const range = { from: START, to: NOW };

  it.each<SearchFilter>([range, { ...range, authorName: 'a', hasAttachment: true, url: { kind: 'domain', domain: 'example.com' } }])('walks the FTS rowid for %j', async (filter) => {
    const detail = await plan(searchSQL(fullTextSource({ words: ['cat'] }, filter), page));

    expect(detail).toContain('SCAN posts_fts VIRTUAL TABLE');
    expect(detail).not.toMatch(/SEARCH p USING (COVERING )?INDEX posts_created_idx/);
    expect(detail).not.toContain('TEMP B-TREE');
  });

  it('reads only the range for a short query, and finds its start in the time index alone', async () => {
    const short = await plan(searchSQL(substringSource({ patterns: ['%猫%'], words: ['猫'], since: START }, range), page));

    expect(short).toContain('SEARCH p USING INDEX posts_created_idx (created_at>? AND created_at<?)');
    expect(await plan(scanStartSQL(range, 10))).toContain('COVERING INDEX posts_created_idx');
  });

  it('reads the start of a range that holds more posts than asked', async () => {
    const search = createSearchRepository(createDB(env.DB));

    expect((await search.scanStart({ from: START }, 2))._unsafeUnwrap()).toBe(START + 4);
    expect((await search.scanStart({ from: START }, 6))._unsafeUnwrap()).toBeNull();
  });

  it('reads the start of the posts whose URLs are left to check, on both paths', async () => {
    const search = createSearchRepository(createDB(env.DB));
    const filter = { url: { kind: 'domain', domain: 'example.com' } } as const;
    const fts = { words: ['cat'] };
    const like = { patterns: ['%猫%'], words: ['猫'], since: START };

    // Posts 1, 3, 5 and 6 hold example.com; every post but 4 holds 猫.
    expect((await search.fullTextStart(fts, filter, 2))._unsafeUnwrap()).toBe(START + 3);
    expect((await search.fullTextStart(fts, filter, 4))._unsafeUnwrap()).toBeNull();
    expect((await search.substringStart(like, filter, 2))._unsafeUnwrap()).toBe(START + 3);
    expect(await plan(candidateStartSQL(fullTextSource(fts, filter), 2))).not.toContain('TEMP B-TREE');
  });

  it('names the first candidate past the checked ones, and reads no more than those', async () => {
    const search = createSearchRepository(createDB(env.DB));
    const filter = { url: { kind: 'domain', domain: 'example.com' } } as const;
    const fts = { words: ['cat'] };

    // Candidates 1, 3, 5 and 6; only 1 and 5 hold a URL of example.com.
    const read = async (sort: 'new' | 'old' | 'relevance', checked: number) => {
      const { rows, unchecked } = (await search.fullText(fts, filter, { sort, limit: 10, window: 1000, checked }))._unsafeUnwrap();
      return [rows.map((row) => row.seq), unchecked];
    };
    expect(await read('new', 2)).toEqual([[5], { seq: 3, createdAt: START + 3 }]);
    expect(await read('old', 2)).toEqual([[1], { seq: 5, createdAt: START + 5 }]);
    expect(await read('relevance', 3)).toEqual([[5], { seq: 1, createdAt: START + 1 }]);
    expect(await read('relevance', 4)).toEqual([[5, 1], null]);
  });
});
