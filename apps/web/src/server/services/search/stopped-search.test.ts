import type { BoardSlug, SearchCursor, ThreadID, Trip } from '@bot-2ch/domain/model';
import { RELEVANCE_WINDOW } from '@bot-2ch/domain/read-params';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDB } from '../../repositories/d1';
import { createLatestRepository } from '../../repositories/latest';
import { createSearchRepository } from '../../repositories/search';
import { migratedSQLite, seedBoard, seedPost, seedThread } from '../../repositories/sqlite.fixture';
import { createSocialService } from '../social';
import type { SocialServiceDeps } from '../social';
import type { SearchInput } from '../types';
import { createSearchService } from './index';
import type { SearchServiceDeps } from './keyword';

// Searches whose word most posts hold and whose filter few pass, over the real SQL: a call stops after 2000 posts of
// the index and says where, and going on from there finds the rest (specs/stopped-search.qnt).

const NOW = 1_900_000_000_000;
const SECOND = 1000;
const POSTS = 5000;
const EVERY = 700;
const WALKED = 2000;
const BOB = 'bob';
const TRIP = 'AbCdEfGhIj' as Trip;
const QUIET = 'quiet' as BoardSlug;

let db: DatabaseSync;

/** One post a second, the first POSTS of them before NOW; every 700th is a hit. */
const timeOf = (seq: number): number => NOW + (seq - POSTS) * SECOND;
const isHit = (seq: number): boolean => seq % EVERY === 0;

const write = (from: number, to: number): void => {
  db.exec('BEGIN');
  for (let seq = from; seq <= to; seq += 1)
    seedPost(db, {
      thread: isHit(seq) ? 'Q' : 'T',
      no: seq,
      seq,
      text: `migration ${seq} ${isHit(seq) ? 'abcd v2 https://example.com/' : 'abc bcd https://example.org/'}`,
      name: isHit(seq) ? BOB : 'a',
      trip: TRIP,
      createdAt: timeOf(seq),
    });
  db.exec('COMMIT');
};

const statement = (sql: string, binds: readonly SQLInputValue[] = []) => ({
  bind: (...values: readonly SQLInputValue[]) => statement(sql, values),
  all: () => Promise.resolve({ results: db.prepare(sql).all(...binds) }),
  first: () => Promise.resolve(db.prepare(sql).get(...binds) ?? null),
});

const fakeD1 = {
  prepare: (sql: string) => statement(sql),
  batch: (statements: readonly ReturnType<typeof statement>[]) => Promise.all(statements.map((each) => each.all())),
} as unknown as D1Database;

const services = () => {
  const d1 = createDB(fakeD1);
  const boards = { require: () => okAsync({ slug: QUIET }) } as unknown as SearchServiceDeps['boards'];
  return {
    search: createSearchService({ boards, search: createSearchRepository(d1), index: undefined, now: () => NOW }),
    social: createSocialService({ boards, latest: createLatestRepository(d1), now: () => NOW } as unknown as SocialServiceDeps),
  };
};

type Page = { readonly seqs: readonly number[]; readonly cursor: string | null; readonly searchedFrom?: number; readonly searchedTo?: number };
type ReadPage = (cursor: string | undefined) => Promise<Page>;
type Search = Omit<SearchInput, 'cursor'>;

const searchPages =
  (input: Search): ReadPage =>
  async (cursor) => {
    const { hits, nextCursor, ...said } = (await services().search.search({ limit: 3, ...input, cursor: cursor as SearchCursor | undefined }))._unsafeUnwrap();
    return { ...said, seqs: hits.map((hit) => hit.no), cursor: nextCursor };
  };

const latestPages =
  (input: { readonly query: string; readonly board?: BoardSlug; readonly limit?: number }): ReadPage =>
  async (cursor) => {
    const { posts, nextCursor, ...said } = (await services().social.latest({ limit: 3, ...input, cursor }))._unsafeUnwrap();
    return { ...said, seqs: posts.map((post) => post.no), cursor: nextCursor };
  };

const pagesFrom = async (read: ReadPage, between: (page: number) => void, cursor?: string, count = 1): Promise<readonly Page[]> => {
  const page = await read(cursor);
  between(count);
  return page.cursor === null ? [page] : [page, ...(await pagesFrom(read, between, page.cursor, count + 1))];
};

const HITS = Array.from({ length: POSTS / EVERY }, (_, index) => (index + 1) * EVERY);
const nothing = (): void => undefined;

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'news', createdAt: 0 });
  seedBoard(db, { slug: 'quiet', createdAt: 0 });
  seedThread(db, { id: 'T', board: 'news', createdAt: 0, lastPostedAt: 0 });
  seedThread(db, { id: 'Q', board: 'quiet', createdAt: 0, lastPostedAt: 0 });
  // The schema caps a thread at 1000 posts; two long threads keep this seed small.
  db.exec('PRAGMA ignore_check_constraints = ON');
  write(1, POSTS);
});

const FEW_PASS: readonly (readonly [name: string, input: Omit<Search, 'sort'>])[] = [
  ['an author', { query: 'migration', authorName: BOB }],
  ['a quiet board', { query: 'migration', board: QUIET }],
  ['a word whose trigrams stand apart elsewhere', { query: 'abcd' }],
  ['a short word', { query: 'migration v2' }],
  ['a trip and an author', { query: 'migration', trip: TRIP, authorName: BOB }],
  ['a URL and an author', { query: 'migration', url: { kind: 'any' }, authorName: BOB }],
];

describe('a search few posts pass', () => {
  const sorted = (['new', 'old'] as const).flatMap((sort) => FEW_PASS.map(([name, input]) => [`${sort} with ${name}`, () => searchPages({ ...input, sort }), sort] as const));

  it.each([
    ...sorted,
    ['latest of a quiet board', () => latestPages({ query: 'migration', board: QUIET }), 'new'],
    ['latest with a short word', () => latestPages({ query: 'v2 migration' }), 'new'],
  ] as const)('%s: no hit is lost or repeated from call to call, whatever is written and deleted meanwhile', async (_name, read, sort) => {
    const inOrder = (seqs: readonly number[]) => seqs.toSorted((a, b) => (sort === 'new' ? b - a : a - b));

    const quiet = await pagesFrom(read(), nothing);
    expect(quiet.flatMap(({ seqs }) => seqs)).toEqual(inOrder(HITS));
    expect(quiet.length).toBeGreaterThan(2);

    const busy = await pagesFrom(read(), (count) => {
      if (count > 3) return;
      write(POSTS + (count - 1) * 100 + 1, POSTS + count * 100);
      db.exec(`UPDATE posts SET deleted_at = 1 WHERE seq IN (${count * 1000 + 1}, ${count * 1000 + 2}, ${count * 1000 + 3})`);
    });
    const seen = busy.flatMap(({ seqs }) => seqs);
    expect(seen.filter((seq) => seq <= POSTS)).toEqual(inOrder(HITS));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it.each(['new', 'old', 'latest'] as const)('starts the next call of %s with the very post the last one stopped at', async (sort) => {
    db.exec("UPDATE posts SET author_name = 'bob', thread_id = 'Q' WHERE seq IN (1000, 2001, 3000, 4001)");
    const expected = [...HITS, 1000, 2001, 3000, 4001].toSorted((a, b) => (sort === 'old' ? a - b : b - a));
    const read = sort === 'latest' ? latestPages({ query: 'migration', board: QUIET, limit: 20 }) : searchPages({ query: 'migration', authorName: BOB, sort, limit: 20 });

    const pages = await pagesFrom(read, nothing);

    expect(pages.flatMap(({ seqs }) => seqs)).toEqual(expected);
    expect(pages).toHaveLength(3);
  });

  it('says from when `new` and latest looked, and nothing once everything was read', async () => {
    for (const read of [searchPages({ query: 'migration', authorName: BOB, sort: 'new' }), latestPages({ query: 'migration', board: QUIET })]) {
      const pages = await pagesFrom(read, nothing);

      expect(pages.map(({ searchedFrom }) => searchedFrom)).toEqual([timeOf(POSTS - WALKED) + 1, timeOf(POSTS - 2 * WALKED) + 1, undefined]);
      expect(pages.map(({ searchedTo }) => searchedTo)).toEqual([undefined, undefined, undefined]);
    }
  });

  it('says up to when `old` looked', async () => {
    const pages = await pagesFrom(searchPages({ query: 'migration', authorName: BOB, sort: 'old' }), nothing);

    expect(pages.map(({ searchedTo }) => searchedTo)).toEqual([timeOf(WALKED + 1), timeOf(2 * WALKED + 1), undefined]);
    expect(pages.map(({ searchedFrom }) => searchedFrom)).toEqual([undefined, undefined, undefined]);
  });

  it.each([
    ['new', (page: Page) => ({ to: page.searchedFrom })],
    ['old', (page: Page) => ({ from: page.searchedTo })],
  ] as const)('goes on by time as well as by cursor: %s', async (sort, range) => {
    const read = async (times: Pick<Search, 'from' | 'to'>, calls: number): Promise<readonly number[]> => {
      const page = await searchPages({ query: 'migration', authorName: BOB, sort, limit: 20, ...times })(undefined);
      const next = range(page);
      expect(calls).toBeLessThan(5);
      return Object.values(next).every((time) => time === undefined) ? page.seqs : [...page.seqs, ...(await read(next, calls + 1))];
    };

    expect(await read({}, 1)).toEqual(sort === 'new' ? HITS.toReversed() : HITS);
  });

  it('answers as ever, without a word, when the page is full or the index runs out', async () => {
    expect(await searchPages({ query: 'migration', sort: 'new' })(undefined)).toEqual({ seqs: [POSTS, POSTS - 1, POSTS - 2], cursor: expect.any(String) });
    expect(await searchPages({ query: 'migration', sort: 'old' })(undefined)).toEqual({ seqs: [1, 2, 3], cursor: expect.any(String) });
    expect(await searchPages({ query: '"migration 4321"', sort: 'new' })(undefined)).toEqual({ seqs: [4321], cursor: null });
    expect(await latestPages({ query: '"migration 4321"' })(undefined)).toEqual({ seqs: [4321], cursor: null });
  });

  it('is silent when every post of its range was looked at', async () => {
    const from = timeOf(POSTS - 9);
    const to = timeOf(11);

    expect(await searchPages({ query: 'migration', authorName: BOB, sort: 'new', from })(undefined)).toEqual({ seqs: [], cursor: null });
    expect(await searchPages({ query: 'migration', authorName: BOB, sort: 'old', to })(undefined)).toEqual({ seqs: [], cursor: null });
    expect(await searchPages({ query: 'migration', authorName: BOB, sort: 'new', from: timeOf(POSTS - WALKED + 1) })(undefined)).toEqual({ seqs: [4900, 4200, 3500], cursor: null });
  });

  it('still goes on past the posts a short query left unchecked for a URL', async () => {
    db.exec("UPDATE posts SET body_inline = 'v2 none', excerpt = 'v2 none', created_at = 0 WHERE seq > 2500");
    const page = await createSearchRepository(createDB(fakeD1)).substring(
      { words: ['v2'], patterns: ['%v2%'], since: 0 },
      { url: { kind: 'domain', domain: 'nowhere.example' } },
      { sort: 'new', limit: 3, window: 1000, checked: 2000, walked: WALKED },
    );

    expect(page._unsafeUnwrap()).toEqual({ rows: [], unchecked: { seq: 3000, createdAt: 0 }, stopped: null });
  });

  it.each(['new', 'old', 'relevance'] as const)('looks through a whole thread by %s', async (sort) => {
    seedThread(db, { id: 'U', board: 'news', createdAt: 0, lastPostedAt: 0 });
    db.exec("UPDATE posts SET thread_id = 'U' WHERE seq IN (5, 6, 7)");

    const page = await searchPages({ query: 'migration', threadID: 'U' as ThreadID, sort })(undefined);

    expect({ ...page, seqs: page.seqs.toSorted((a, b) => a - b) }).toEqual({ seqs: [5, 6, 7], cursor: null });
  });

  it('ranks every match for relevance, however far back', async () => {
    const page = await searchPages({ query: 'migration', authorName: BOB, sort: 'relevance', limit: 20 })(undefined);

    expect(page.seqs.toSorted((a, b) => a - b)).toEqual(HITS);
    expect(page).not.toHaveProperty('searchedFrom');
  });
});

describe('a search by relevance over more posts than it looks at', () => {
  const RANKED = 5000;
  const NEWEST = POSTS + 1500;
  const STOP = NEWEST - RANKED;
  const FROM = timeOf(STOP) + 1;
  const LATER = Array.from({ length: Math.floor(NEWEST / EVERY) }, (_, index) => (index + 1) * EVERY);
  const byBob = { query: 'migration', authorName: BOB, sort: 'relevance' } as const;
  const sorted = (pages: readonly Page[]) => pages.flatMap(({ seqs }) => seqs).toSorted((a, b) => a - b);

  beforeEach(() => {
    write(POSTS + 1, NEWEST);
    db.exec(`UPDATE posts SET author_name = 'bob', thread_id = 'Q' WHERE seq = ${STOP}`);
  });

  it.each([
    ['an author', byBob],
    ['a quiet board', { query: 'migration', board: QUIET, sort: 'relevance' }],
    ['a trip and an author', { ...byBob, trip: TRIP }],
    ['a URL and an author', { ...byBob, url: { kind: 'any' } }],
  ] as const)('ranks the newest posts, says from when on every page, and finds the rest before that time: %s', async (_name, input) => {
    const newer = await pagesFrom(searchPages(input), nothing);

    expect(sorted(newer)).toEqual(LATER.filter((seq) => seq > STOP));
    expect(newer.length).toBeGreaterThan(2);
    expect(newer.map(({ searchedFrom }) => searchedFrom)).toEqual(newer.map(() => FROM));

    const older = await pagesFrom(searchPages({ ...input, to: FROM }), nothing);

    expect(sorted(older)).toEqual([700, 1400, STOP]);
    expect(older.map(({ searchedFrom }) => searchedFrom)).toEqual(older.map(() => undefined));
  });

  it('keeps the posts of its first page, whatever is written and deleted before the next', async () => {
    const newer = await pagesFrom(searchPages(byBob), (count) => {
      write(NEWEST + (count - 1) * 100 + 1, NEWEST + count * 100);
      db.exec(`UPDATE posts SET deleted_at = 1 WHERE author_name = 'a' AND seq BETWEEN ${4000 + count * 200} AND ${4199 + count * 200}`);
    });

    expect(sorted(newer)).toEqual(LATER.filter((seq) => seq > STOP));
    expect(newer.map(({ searchedFrom }) => searchedFrom)).toEqual(newer.map(() => FROM));
  });

  it('returns on its later pages every hit of one large page, also those written in the millisecond of the post it stopped at', async () => {
    db.exec(`UPDATE posts SET created_at = ${timeOf(STOP)} WHERE seq = ${LATER.find((seq) => seq > STOP)}`);

    const whole = await searchPages({ ...byBob, limit: 100 })(undefined);
    const newer = await pagesFrom(searchPages(byBob), nothing);

    expect(whole.seqs).toHaveLength(LATER.filter((seq) => seq > STOP).length);
    expect(newer.flatMap(({ seqs }) => seqs)).toEqual(whole.seqs);
  });

  it('goes on with a cursor made before it kept the post, by time alone', async () => {
    const [first] = await pagesFrom(searchPages(byBob), nothing);
    const old = first?.cursor?.replace(/~~.*$/, `~${FROM.toString(36)}`);

    const page = await searchPages({ ...byBob, limit: 100 })(old);

    expect(old).toMatch(/^s1_r_[0-9a-z]+_[0-9a-z]+_[0-9a-z]+~[0-9a-z]+$/);
    expect(sorted([...(first === undefined ? [] : [first]), page])).toEqual(LATER.filter((seq) => seq > STOP));
    expect(page.searchedFrom).toBe(FROM);
  });

  it.each([
    ['enough posts pass to fill what it ranks', 'migration'],
    ['a short query fills it', 'v2 mi'],
  ])('says from when it ranked on every page when %s, and finds the rest before that time', async (_name, query) => {
    db.exec("UPDATE posts SET excerpt = 'v2 mi', body_inline = 'migration v2 mi', search_text = NULL WHERE 1");
    const pages = await pagesFrom(searchPages({ query, sort: 'relevance', limit: 400 }), nothing);
    const from = timeOf(NEWEST - RELEVANCE_WINDOW) + 1;

    expect(sorted(pages)).toEqual(Array.from({ length: RELEVANCE_WINDOW }, (_, index) => NEWEST - RELEVANCE_WINDOW + index + 1));
    expect(pages.map(({ searchedFrom }) => searchedFrom)).toEqual([from, from, from]);

    const next = await searchPages({ query, sort: 'relevance', limit: 1000, to: from })(undefined);
    expect(Math.max(...next.seqs)).toBe(NEWEST - RELEVANCE_WINDOW);
  });

  it('says nothing when what it ranked is all there is', async () => {
    db.exec(`UPDATE posts SET deleted_at = 1 WHERE seq <= ${NEWEST - RELEVANCE_WINDOW}`);
    db.exec(`DELETE FROM posts WHERE seq <= ${NEWEST - RELEVANCE_WINDOW}`);

    const page = await searchPages({ query: 'migration', sort: 'relevance', limit: 10 })(undefined);

    expect(page).toEqual({ seqs: expect.any(Array), cursor: expect.any(String) });
    expect(page.seqs).toHaveLength(10);
  });

  it('says nothing when the posts left were written before the range', async () => {
    const page = await searchPages({ query: 'migration', sort: 'relevance', limit: 10, from: timeOf(NEWEST - RELEVANCE_WINDOW + 1) })(undefined);

    expect(page).not.toHaveProperty('searchedFrom');
  });

  it('looks at every post again when there are no more than it may', async () => {
    db.exec(`UPDATE posts SET deleted_at = 1 WHERE seq <= ${STOP}`);
    const pages = await pagesFrom(searchPages(byBob), nothing);

    expect(sorted(pages)).toEqual(LATER.filter((seq) => seq > STOP));
    expect(pages.map(({ searchedFrom }) => searchedFrom)).toEqual(pages.map(() => undefined));
  });
});
