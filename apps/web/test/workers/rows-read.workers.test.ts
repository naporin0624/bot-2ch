import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DB } from '../../src/server/repositories/d1';
import { branchesStatement } from '../../src/server/repositories/thread-branches';
import { createThreadOutlineRepository } from '../../src/server/repositories/thread-outline';
import { createTopicRepository } from '../../src/server/repositories/thread-topics';
import type { PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { OPENING_NO, OPENING_READ_CHARS } from '@bot-2ch/domain/thread-opening';
import { RELEVANCE_WINDOW } from '@bot-2ch/domain/read-params';
import { TIME_MARGIN } from '../../src/server/repositories/walk-sql';
import { SHORT_QUERY_SCAN_LIMIT } from '../../src/server/services/search/keyword';
import { meter, request } from './counting-services';
import type { CountingServices } from './counting-services';
import { NOW, resetDB, seedBoard } from './seed';

// The rows D1 bills for the heavy reads (#134, #140), over the real Cache API. The limits are per row of the
// seed, so a statement that starts reading every post, or one that is no longer shared, goes over them.

const BOARDS = ['aa', 'bb', 'cc'];
const THREADS = 60;
const POSTS = 3000;
const OLD_POSTS = 5000;
const PAGE = 20;

/** One count reads each post of the window from the index and again from the sort for GROUP BY. */
const ONE_COUNT = 2 * POSTS;

/** Rows read for each thread looked up by id: the thread, its board and their index entries. */
const PER_LOOKUP = 4;

/** The ranking looks up twice the rows it needs, so that closed threads rarely cost another statement. */
const ONE_PAGE = 2 * (PAGE + 1) * PER_LOOKUP;

const FEW = 20;

/** Rows read for each post a short search walks. */
const PER_WALKED = 1;

/** Relevance reads each match with its thread and board, and again to score and to sort them all. */
const PER_SCORED = 6;

/** A full relevance window reads the posts just below it once, for the time it was searched back to. */
const BELOW_WINDOW = TIME_MARGIN;

const seedPosts = async (): Promise<void> => {
  await env.DB.prepare(
    `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i < ?1 - 1)
     INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count)
     SELECT printf('thread-%03d', i), CASE i % 3 WHEN 0 THEN 'aa' WHEN 1 THEN 'bb' ELSE 'cc' END, 'title ' || i, 'a', ?2, ?2, 60 FROM s`,
  )
    .bind(THREADS, NOW)
    .run();
  await env.DB.prepare(
    `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i < ?1 - 1)
     INSERT INTO posts (thread_id, no, seq, author_name, principal, body_inline, body_chars, text_chars, excerpt, created_at)
     SELECT printf('thread-%03d', i % ?2), i / ?2 + 1, i + 1, 'a', 'a', 'x', 1, 1, 'x', ?4 - ?1 + i - CASE WHEN i < ?3 THEN 200000000 ELSE 0 END FROM s`,
  )
    .bind(POSTS + OLD_POSTS, THREADS, OLD_POSTS, NOW)
    .run();
};

let db: DB;
beforeAll(async () => {
  db = await resetDB();
  for (const slug of BOARDS) await seedBoard(slug);
  await seedPosts();
  await seedTopics();
});

/** Two requests in a row over a cache of their own: the rows each one read. */
const readTwice = async (cacheName: string, run: (services: CountingServices) => Promise<unknown>) => {
  const first = await request({ db, cacheName }, run);
  const second = await request({ db, cacheName }, run);
  return { first: first.rowsRead, second: second.rowsRead };
};

const hotIDs = async (services: CountingServices, sort: 'momentum' | 'latest' = 'latest') =>
  (await services.social.hot({ window: '24h', sort, limit: PAGE }))._unsafeUnwrap().threads.map((thread) => thread.id);

describe('the meter', () => {
  it.each([
    ['all', async (d1: D1Database) => d1.prepare('SELECT id FROM threads').all()],
    ['first', async (d1: D1Database) => d1.prepare('SELECT COUNT(*) FROM threads').first()],
    ['raw', async (d1: D1Database) => d1.prepare('SELECT id FROM threads').raw()],
    ['batch', async (d1: D1Database) => d1.batch([d1.prepare('SELECT id FROM threads')])],
  ])('counts the rows of %s()', async (_name, run) => {
    const metered = meter(db);
    await run(metered.db.$client);

    expect(metered.rowsRead()).toBeGreaterThanOrEqual(THREADS);
  });
});

/** 3 active topics, begun at post 100 of their threads, among 50 that expired and were never closed. */
const seedTopics = async (): Promise<void> => {
  await env.DB.prepare(
    `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i < 52)
     INSERT INTO thread_topics (thread_id, ask, start_no, started_at, ends_at, created_by)
     SELECT printf('thread-%03d', i), 'ask', 100, ?1 - 1000 + i, CASE WHEN i < 3 THEN ?1 + 1000 ELSE ?1 - i END, 'admin' FROM s`,
  )
    .bind(NOW)
    .run();
};

/** Rows read for the 3 active topics with their threads and boards. */
const TOPICS = 20;

describe('rows read', () => {
  it.each(['momentum', 'latest'] as const)('hot threads by %s: one pass over the window, then only the page', async (sort) => {
    const { first, second } = await readTwice(`rows-hot-${sort}`, async (services) => expect(await hotIDs(services, sort)).toHaveLength(PAGE));

    expect(first).toBeLessThanOrEqual(ONE_COUNT + ONE_PAGE + FEW);
    expect(second).toBeLessThanOrEqual(ONE_PAGE + FEW);
  });

  it('list_boards: one pass over the window, then only the threads posted to', async () => {
    const { first, second } = await readTwice('rows-boards', async (services) =>
      expect((await services.board.list({ sort: 'new', direction: 'desc' }))._unsafeUnwrap().items.map((row) => row.posts24h)).toEqual([1000, 1000, 1000]),
    );

    expect(first).toBeLessThanOrEqual(ONE_COUNT + THREADS * PER_LOOKUP + FEW);
    expect(second).toBeLessThanOrEqual(THREADS * PER_LOOKUP + FEW);
  });

  it('board activity: one pass over the threads, then only the boards', async () => {
    const { first, second } = await readTwice('rows-activity', async (services) => expect((await services.social.boardActivity())._unsafeUnwrap().map((row) => row.threadCount)).toEqual([20, 20, 20]));

    expect(first).toBeLessThanOrEqual(THREADS + FEW);
    expect(second).toBeLessThanOrEqual(BOARDS.length * 2);
  });

  it('the active topics: none of the expired rows', async () => {
    const metered = meter(db);

    expect((await createTopicRepository(metered.db).active(NOW))._unsafeUnwrap()).toHaveLength(3);
    expect(metered.rowsRead()).toBeLessThanOrEqual(TOPICS);
  });

  it('the active topics for a trip that never posted: only the posts written since they started besides', async () => {
    const written = await env.DB.prepare("SELECT COUNT(*) AS n FROM posts WHERE thread_id IN ('thread-000', 'thread-001', 'thread-002') AND no > 100").first<{ n: number }>();
    const metered = meter(db);

    const topics = (await createTopicRepository(metered.db).active(NOW, 'AbCdEfGhIj' as Trip))._unsafeUnwrap();

    expect(topics.map((topic) => topic.joined)).toEqual([false, false, false]);
    expect(metered.rowsRead()).toBeLessThanOrEqual(TOPICS + (written?.n ?? 0));
  });

  it('the start of a thread: post 1 alone, by its key, and what corrects it', async () => {
    const metered = meter(db);

    expect((await createThreadOutlineRepository(metered.db).startOf('thread-000' as ThreadID, OPENING_NO, OPENING_READ_CHARS))._unsafeUnwrap()).toMatchObject({ correctedBy: [] });
    expect(metered.rowsRead()).toBeLessThanOrEqual(5);
  });

  it('the branches of a page: next to nothing in a thread that no thread left, and otherwise its posts and the threads that left them', async () => {
    const page = Array.from({ length: PAGE }, (_, index) => (index + 1) as PostNo);
    const read = async () => {
      const metered = meter(db);
      await branchesStatement(metered.db.$client, 'thread-001' as ThreadID, page).all();
      return metered.rowsRead();
    };
    const none = await read();
    await env.DB.prepare("INSERT INTO thread_branches (thread_id, source_thread_id, source_no) VALUES ('thread-002', 'thread-001', 1), ('thread-003', 'thread-001', 1)").run();
    const two = await read();
    await env.DB.prepare('DELETE FROM thread_branches').run();

    expect(none).toBeLessThanOrEqual(1);
    expect(two).toBeLessThanOrEqual(PAGE + 2 * PER_LOOKUP + 1);
  });

  it('the ranking and list_boards share one count of the day', async () => {
    const cacheName = 'rows-shared';
    await request({ db, cacheName }, hotIDs);
    const boards = await request({ db, cacheName }, async (services) => services.board.list({ sort: 'new', direction: 'desc' }));

    expect(boards.rowsRead).toBeLessThanOrEqual(THREADS * PER_LOOKUP + FEW);
  });

  it.each([
    ['ね', 'new', 0, SHORT_QUERY_SCAN_LIMIT * PER_WALKED + FEW],
    ['ね', 'relevance', 0, SHORT_QUERY_SCAN_LIMIT * PER_WALKED + FEW],
    ['x', 'new', PAGE, (PAGE + 1) * (PER_WALKED + PER_LOOKUP) + 2 * PAGE + FEW],
    ['x', 'relevance', PAGE, RELEVANCE_WINDOW * PER_SCORED + BELOW_WINDOW + 5 * PAGE + FEW],
  ] as const)('a search for %s by %s, %i hits: at most the newest posts it may walk, or what its page takes', async (query, sort, hits, limit) => {
    const { answer, rowsRead } = await request({ db, cacheName: 'rows-search' }, async (services) => services.search.search({ query, sort, limit: PAGE }));

    expect(answer._unsafeUnwrap().hits).toHaveLength(hits);
    expect(rowsRead).toBeLessThanOrEqual(limit);
  });
});
