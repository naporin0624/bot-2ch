import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBoardRepository } from '../../src/server/repositories/boards';
import { listBoardsSQL } from '../../src/server/repositories/boards-sql';
import { createModerationRepository } from '../../src/server/repositories/moderation';
import type { BoardRepository, NewPost, PostRepository, SearchRepository, SearchRow, ThreadRepository, UpdatesRepository } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createSearchRepository, createUpdatesRepository, timeStartSQL, UPDATES_SQL } from '../../src/server/repositories/search';
import { fullTextSource, searchSQL, substringSource } from '../../src/server/repositories/search-sql';
import { fragment } from '../../src/server/repositories/sql';
import type { Fragment } from '../../src/server/repositories/sql';
import { createThreadRepository } from '../../src/server/repositories/threads';
import { listThreadsSQL } from '../../src/server/repositories/threads-sql';
import { ALICE, NOW, OTHER_THREAD, resetDB, seedBoard, seedThread, SLUG, THREAD } from './seed';

// Ordering, keyset cursors, filters and query plans of the read tools (plan 2026-12-19-order-limit, specs/keyset-paging.qnt).

let boards: BoardRepository;
let threads: ThreadRepository;
let posts: PostRepository;
let search: SearchRepository;
let updates: UpdatesRepository;

beforeEach(async () => {
  const db = await resetDB();
  boards = createBoardRepository(db);
  threads = createThreadRepository(db);
  posts = createPostRepository(db);
  search = createSearchRepository(db);
  updates = createUpdatesRepository(db);
});

const threadID = (n: number) => `01JFZ8Y3X5K7M9N0P1Q2R3S${String(n).padStart(3, '0')}` as ThreadID;

const newPost = (text: string, fields: Partial<NewPost> = {}): NewPost => ({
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
  now: NOW,
  ...fields,
});

const plan = async (fragment: Fragment): Promise<string> => {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${fragment.sql}`)
    .bind(...fragment.binds)
    .all<{ detail: string }>();
  return results.map((row) => row.detail).join('\n');
};

describe('list_boards order', () => {
  beforeEach(async () => {
    await seedBoard('aa', { createdAt: 1, lastPostedAt: 30 });
    await seedBoard('bb', { createdAt: 2, lastPostedAt: 10 });
    await seedBoard('cc', { createdAt: 2, lastPostedAt: 20 });
    await seedBoard('dd', { createdAt: 9, lastPostedAt: 99, deletedAt: 10 });
  });

  const slugs = async (sort: 'new' | 'bump', direction: 'asc' | 'desc', after?: { at: number; id: string }, limit = 10) =>
    (await boards.list({ order: { sort, direction }, counts: [], ...(after === undefined ? {} : { after }), limit })).map((rows) => rows.map((row) => row.board.slug));

  it.each([
    ['new', 'desc', ['cc', 'bb', 'aa']],
    ['new', 'asc', ['aa', 'bb', 'cc']],
    ['bump', 'desc', ['aa', 'cc', 'bb']],
    ['bump', 'asc', ['bb', 'cc', 'aa']],
  ] as const)('%s %s', async (sort, direction, expected) => {
    expect(await slugs(sort, direction)).toEqual(ok(expected));
  });

  it.each([
    ['new', 'desc', { at: 2, id: 'cc' }, ['bb', 'aa']],
    ['new', 'asc', { at: 2, id: 'bb' }, ['cc']],
    ['bump', 'desc', { at: 20, id: 'cc' }, ['bb']],
    ['bump', 'asc', { at: 20, id: 'cc' }, ['aa']],
  ] as const)('%s %s continues strictly after %j', async (sort, direction, after, expected) => {
    expect(await slugs(sort, direction, after)).toEqual(ok(expected));
  });

  it('keeps a board’s activity at its latest post: thread inserts and bumps move it, older ones do not', async () => {
    await seedThread(THREAD, { board: 'bb', lastPostedAt: 50 });
    await posts.append(THREAD, newPost('x', { now: 70 }));
    await seedThread(OTHER_THREAD, { board: 'bb', lastPostedAt: 5 });

    expect((await boards.require('bb' as BoardSlug)).map((board) => board.lastPostedAt)).toEqual(ok(70));
    expect(await slugs('bump', 'desc')).toEqual(ok(['bb', 'aa', 'cc']));
  });

  it.each([
    ['new', 'desc'],
    ['new', 'asc'],
    ['bump', 'desc'],
    ['bump', 'asc'],
  ] as const)('reads %s %s through its index without sorting', async (sort, direction) => {
    const detail = await plan(listBoardsSQL({ order: { sort, direction }, counts: [], after: { at: 2, id: 'bb' }, limit: 5 }));

    // The window's per-board count groups in a temp b-tree; the boards themselves come in index order.
    expect(detail).toContain(sort === 'new' ? 'boards_new_idx' : 'boards_bump_idx');
    expect(detail).not.toContain('FOR ORDER BY');
  });
});

describe('list_threads order and title filter', () => {
  const titles = ['猫の集会所', '犬の散歩', '猫カフェ巡り', '100%_割引の話', 'ねこ'];

  beforeEach(async () => {
    await seedBoard();
    await seedBoard('misc');
    for (const [index, title] of titles.entries()) await seedThread(threadID(index), { title, createdAt: index, lastPostedAt: 100 - index });
    await seedThread(threadID(9), { title: '猫の別板', board: 'misc' });
  });

  const ids = async (query: Parameters<ThreadRepository['list']>[1]) => (await threads.list(SLUG, query)).map((rows) => rows.map((row) => row.title));

  it.each([
    ['new', 'asc', titles],
    ['new', 'desc', titles.toReversed()],
    ['bump', 'desc', titles],
    ['bump', 'asc', titles.toReversed()],
  ] as const)('%s %s', async (sort, direction, expected) => {
    expect(await ids({ order: { sort, direction }, limit: 10 })).toEqual(ok(expected));
  });

  it('pages new asc with a cursor while new threads arrive, without repeats or gaps', async () => {
    const order = { sort: 'new', direction: 'asc' } as const;
    const first = (await threads.list(SLUG, { order, limit: 2 }))._unsafeUnwrap();
    await seedThread(threadID(5), { title: '後から', createdAt: 50 });
    const last = first.at(-1);
    const rest = (await threads.list(SLUG, { order, after: { at: last?.createdAt ?? 0, id: last?.id ?? '' }, limit: 10 }))._unsafeUnwrap();

    expect([...first, ...rest].map((thread) => thread.title)).toEqual([...titles, '後から']);
  });

  it.each([
    ['猫の', { kind: 'fullText', needle: '猫の' }, []],
    ['猫の集', { kind: 'fullText', needle: '猫の集' }, ['猫の集会所']],
    ['猫', { kind: 'substring', pattern: '%猫%' }, ['猫の集会所', '猫カフェ巡り']],
    ['%_', { kind: 'substring', pattern: '%\\%\\_%' }, ['100%_割引の話']],
    ['_%', { kind: 'substring', pattern: '%\\_\\%%' }, []],
  ] as const)('filters titles by %j', async (_query, title, expected) => {
    expect(await ids({ order: { sort: 'bump', direction: 'desc' }, limit: 10, title })).toEqual(ok(expected));
  });

  it('matches FTS case-insensitively and drops deleted threads from the title index', async () => {
    await seedThread(threadID(7), { title: 'Cat Lovers' });
    await createModerationRepository((await import('../../src/server/repositories/d1')).createDB(env.DB)).deleteThread(threadID(0), 'x', ALICE, 1);

    expect(await ids({ order: { sort: 'new', direction: 'asc' }, limit: 10, title: { kind: 'fullText', needle: 'cat' } })).toEqual(ok(['Cat Lovers']));
    expect((await env.DB.prepare('SELECT count(*) AS n FROM threads_fts WHERE thread_id = ?').bind(threadID(0)).first<{ n: number }>())?.n).toBe(0);
  });

  it('drops a removed thread from the title index and keeps the others', async () => {
    await env.DB.prepare('DELETE FROM threads WHERE id = ?').bind(threadID(2)).run();

    const left = await env.DB.prepare('SELECT thread_id FROM threads_fts ORDER BY thread_id').all<{ thread_id: string }>();
    expect(left.results.map((row) => row.thread_id)).toEqual([0, 1, 3, 4, 9].map(threadID));
  });

  it('matches the title only, never the thread id the index also holds', async () => {
    expect(await ids({ order: { sort: 'new', direction: 'asc' }, limit: 10, title: { kind: 'fullText', needle: '01JFZ8Y3' } })).toEqual(ok([]));
  });

  it.each(['threads_fts_after_delete', 'threads_fts_after_delete_mark'])('%s finds the thread’s index row through the index, not a scan', async (trigger) => {
    const row = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").bind(trigger).first<{ sql: string }>();
    const body = /BEGIN([\s\S]*);\s*END/.exec(row?.sql ?? '')?.[1] ?? '';
    const keys = body.match(/(OLD|NEW)\.`id`/g) ?? [];
    const detail = await plan(fragment(body.replaceAll(/(OLD|NEW)\.`id`/g, '?'), ...keys.map(() => threadID(1))));

    expect(body).toContain('DELETE FROM');
    expect(detail).not.toMatch(/SCAN threads_fts VIRTUAL TABLE INDEX 0:$/m);
  });

  it.each([
    ['bump', 'desc', 'threads_board_bump_idx'],
    ['bump', 'asc', 'threads_board_bump_idx'],
    ['new', 'desc', 'threads_board_new_idx'],
    ['new', 'asc', 'threads_board_new_idx'],
  ] as const)('reads %s %s through %s without a temp b-tree', async (sort, direction, index) => {
    const detail = await plan(listThreadsSQL(SLUG, { order: { sort, direction }, after: { at: 1, id: 'X' }, limit: 5 }));

    expect(detail).toContain(index);
    expect(detail).not.toContain('TEMP B-TREE');
  });
});

describe('search order, cursors and filters', () => {
  const TRIP = 'AbCdEfGh_-' as Trip;

  beforeEach(async () => {
    await seedBoard();
    await seedThread(THREAD);
    await seedThread(OTHER_THREAD);
    const texts = ['I like my cat', 'cat cat cat cat', `a long text where the cat shows up once ${'and then a lot of filler '.repeat(40)}`, 'dogs only', 'cat'];
    for (const [index, text] of texts.entries()) await posts.append(index % 2 === 0 ? THREAD : OTHER_THREAD, newPost(text, index === 1 ? { author: { name: 'b', trip: TRIP } } : {}));
  });

  const all = async (run: (after: SearchRow | undefined) => Promise<readonly SearchRow[]>, between: () => Promise<void> = async () => undefined): Promise<readonly SearchRow[]> => {
    const pages = async (after: SearchRow | undefined, seen: readonly SearchRow[]): Promise<readonly SearchRow[]> => {
      const page = await run(after);
      await between();
      const kept = page.slice(0, 2);
      return page.length > 2 ? pages(kept.at(-1), [...seen, ...kept]) : [...seen, ...kept];
    };
    return pages(undefined, []);
  };

  const afterOf = (sort: 'relevance' | 'new' | 'old', row: SearchRow | undefined): { readonly after?: SearchAfter } => {
    if (row === undefined) return {};
    return { after: sort === 'relevance' ? { kind: 'score', score: row.score, seq: row.seq, ceiling: row.ceiling } : { kind: 'seq', seq: row.seq } };
  };

  const fullText =
    (sort: 'relevance' | 'new' | 'old', filter = {}) =>
    async (after: SearchRow | undefined) =>
      (await search.fullText({ words: ['cat'] }, filter, { sort, ...afterOf(sort, after), limit: 3, window: 1000, checked: 2000 }))._unsafeUnwrap().rows;

  it.each([
    ['new', [5, 3, 2, 1]],
    ['old', [1, 2, 3, 5]],
  ] as const)('pages %s by seq', async (sort, seqs) => {
    expect((await all(fullText(sort))).map((row) => row.seq)).toEqual(seqs);
  });

  it('pages relevance by a score that does not move: denser posts first, every post once', async () => {
    const rows = await all(fullText('relevance'));

    expect(rows.map((row) => row.seq).toSorted((a, b) => a - b)).toEqual([1, 2, 3, 5]);
    expect(rows.map((row) => row.score)).toEqual(rows.map((row) => row.score).toSorted((a, b) => b - a));
    expect(rows[0]?.seq).toBe(2);
    expect(rows.at(-1)?.seq).toBe(3);
  });

  it.each(['relevance', 'new', 'old'] as const)('never repeats or skips a %s hit while posts are written between pages', async (sort) => {
    const before = (await all(fullText(sort))).map((row) => row.seq);
    let writes = 0;
    const between = async () => {
      writes += 1;
      await posts.append(THREAD, newPost(`${'cat '.repeat(writes)}more`));
    };

    const seen = (await all(fullText(sort), between)).map((row) => row.seq);

    expect(new Set(seen).size).toBe(seen.length);
    expect(before.every((seq) => seen.includes(seq))).toBe(true);
  });

  it('keeps the relevance pages to the posts of its first page’s window while posts are written between pages', async () => {
    const before = (await all(fullText('relevance'))).map((row) => row.seq);
    const between = async () => {
      await posts.append(THREAD, newPost('cat cat cat cat cat'));
    };

    const seen = (await all(fullText('relevance'), between)).map((row) => row.seq);

    expect(seen.toSorted((a, b) => a - b)).toEqual(before.toSorted((a, b) => a - b));
  });

  it('ranks only the newest `window` matches and keeps that window for the next pages', async () => {
    const page = async (after?: SearchAfter) =>
      (await search.fullText({ words: ['cat'] }, {}, { sort: 'relevance', ...(after === undefined ? {} : { after }), limit: 1, window: 2, checked: 2000 }))._unsafeUnwrap().rows;

    const first = await page();
    await posts.append(THREAD, newPost('cat cat cat cat cat cat'));
    const second = await page({ kind: 'score', score: first[0]?.score ?? 0, seq: first[0]?.seq ?? 0, ceiling: first[0]?.ceiling ?? 0 });

    expect(first.map((row) => [row.seq, row.ceiling])).toEqual([[5, 5]]);
    expect(second.map((row) => [row.seq, row.ceiling])).toEqual([[3, 5]]);
  });

  it('filters by thread and by trip on both paths', async () => {
    const seqs = async (filter: object) => (await fullText('new', filter)(undefined)).map((row) => row.seq);
    const short = async (filter: object) =>
      (await search.substring({ patterns: ['%ca%'], words: ['ca'], since: 0 }, filter, { sort: 'new', limit: 10, window: 1000, checked: 2000 }))._unsafeUnwrap().rows.map((row) => row.seq);

    expect(await seqs({ threadID: OTHER_THREAD })).toEqual([2]);
    expect(await seqs({ trip: TRIP })).toEqual([2]);
    expect(await seqs({ threadID: THREAD, trip: TRIP })).toEqual([]);
    expect(await short({ threadID: THREAD })).toEqual([5, 3, 1]);
    expect(await short({ trip: TRIP })).toEqual([2]);
  });

  it('scores the short-query path the same way and pages it by (score, seq)', async () => {
    const run = async (after: SearchRow | undefined) =>
      (await search.substring({ patterns: ['%ca%'], words: ['ca'], since: 0 }, {}, { sort: 'relevance', ...afterOf('relevance', after), limit: 3, window: 1000, checked: 2000 }))._unsafeUnwrap().rows;

    const rows = await all(run);

    expect(rows.map((row) => row.seq).toSorted((a, b) => a - b)).toEqual([1, 2, 3, 5]);
    expect(rows[0]?.seq).toBe(2);
  });

  it('uses the FTS rowid order for new / old and the trip index on the LIKE path', async () => {
    const newest = await plan(searchSQL(fullTextSource({ words: ['cat'] }, {}), { sort: 'new', after: { kind: 'seq', seq: 9 }, limit: 3, window: 1000, checked: 2000 }));
    const byTrip = await plan(searchSQL(substringSource({ patterns: ['%ca%'], words: ['ca'], since: 0 }, { trip: TRIP }), { sort: 'new', limit: 3, window: 1000, checked: 2000 }));

    expect(newest).toContain('VIRTUAL TABLE INDEX');
    expect(newest).not.toContain('TEMP B-TREE');
    expect(byTrip).toContain('posts_author_trip_idx');
    expect(byTrip).not.toContain('TEMP B-TREE');
  });

  it.each(['new', 'old'] as const)('walks the trip index in seq order for a full-text %s search by trip', async (sort) => {
    const detail = await plan(searchSQL(fullTextSource({ words: ['cat'] }, { trip: TRIP }), { sort, after: { kind: 'seq', seq: 9 }, limit: 3, window: 1000, checked: 2000 }));

    expect(detail).toContain('posts_author_trip_idx');
    expect(detail).not.toContain('TEMP B-TREE');
  });

  it('sorts a thread-filtered short search on the thread index (a thread holds at most 1000 posts)', async () => {
    const detail = await plan(searchSQL(substringSource({ patterns: ['%ca%'], words: ['ca'], since: 0 }, { threadID: THREAD }), { sort: 'new', limit: 3, window: 1000, checked: 2000 }));

    expect(detail).toMatch(/USING INDEX sqlite_autoindex_posts_1 \(thread_id=\?\)/);
  });

  it('reads a thread newest first', async () => {
    expect((await posts.range(THREAD, { from: 1, to: 1000, limit: 2, fromEnd: true, order: 'desc' })).map((records) => records.map((record) => record.no))).toEqual(ok([3 as PostNo, 2 as PostNo]));
  });
});

describe('get_updates since_time', () => {
  const T = NOW + 1000;
  const MISC_THREAD = threadID(9);

  beforeEach(async () => {
    await seedBoard();
    await seedBoard('misc');
    await seedThread(THREAD);
    await seedThread(OTHER_THREAD);
    await seedThread(MISC_THREAD, { board: 'misc' });
  });

  const fromTime = async (at: number, board?: BoardSlug) =>
    (await updates.whatsNew({ from: { kind: 'time', at }, ...(board === undefined ? {} : { board }), postsLimit: 10, callsLimit: 10 })).map((changes) => ({
      seqs: changes.rows.map((row) => row.seq),
      maxSeq: changes.maxSeq,
    }));

  it('starts at a post written exactly at the time and leaves out the one a millisecond before', async () => {
    await posts.append(THREAD, newPost('before', { now: T - 1 }));
    await posts.append(THREAD, newPost('at', { now: T }));
    await posts.append(THREAD, newPost('after', { now: T + 1 }));

    expect(await fromTime(T)).toEqual(ok({ seqs: [2, 3], maxSeq: 3 }));
    expect(await fromTime(T + 1)).toEqual(ok({ seqs: [3], maxSeq: 3 }));
  });

  it('starts at the lower seq when two posts share the time, even when it is in the thread the index puts last', async () => {
    await posts.append(THREAD, newPost('earlier', { now: T - 5 }));
    // OTHER_THREAD sorts after THREAD in posts_created_idx (created_at, thread_id), but its post has the lower seq.
    await posts.append(OTHER_THREAD, newPost('first at T', { now: T }));
    await posts.append(THREAD, newPost('second at T', { now: T }));

    expect(await fromTime(T)).toEqual(ok({ seqs: [2, 3], maxSeq: 3 }));
  });

  it.each([
    ['after the last post', T + 1],
    ['in the future', T + 365 * 86_400_000],
  ])('answers no rows and the current position for a time %s', async (_name, at) => {
    await posts.append(THREAD, newPost('a', { now: T - 1 }));
    await posts.append(THREAD, newPost('b', { now: T }));

    expect(await fromTime(at)).toEqual(ok({ seqs: [], maxSeq: 2 }));
  });

  it('answers no rows and position 0 on an empty table', async () => {
    expect(await fromTime(T)).toEqual(ok({ seqs: [], maxSeq: 0 }));
  });

  it('keeps to the board and starts by created_at across boards', async () => {
    await posts.append(MISC_THREAD, newPost('misc before', { now: T - 1 }));
    await posts.append(THREAD, newPost('news at', { now: T }));
    await posts.append(MISC_THREAD, newPost('misc after', { now: T + 1 }));
    await posts.append(OTHER_THREAD, newPost('news after', { now: T + 2 }));

    expect(await fromTime(T, SLUG)).toEqual(ok({ seqs: [2, 4], maxSeq: 4 }));
    expect(await fromTime(T, 'misc' as BoardSlug)).toEqual(ok({ seqs: [3], maxSeq: 4 }));
    expect(await fromTime(T)).toEqual(ok({ seqs: [2, 3, 4], maxSeq: 4 }));
  });

  it('follows the seq order from the start, so a later seq with an earlier clock is still read', async () => {
    await posts.append(THREAD, newPost('at', { now: T }));
    await posts.append(THREAD, newPost('skewed', { now: T - 10 }));

    expect(await fromTime(T)).toEqual(ok({ seqs: [1, 2], maxSeq: 2 }));
  });

  it('reads the start through posts_created_idx and the rows through posts_seq_idx, without a scan', async () => {
    const detail = await plan(fragment(UPDATES_SQL, null, SLUG, 10, T, null, null));

    expect(detail).toContain('SEARCH p USING INDEX posts_seq_idx (seq>?)');
    expect(detail).toContain('posts_created_idx (created_at>?)');
    // The bound list of excluded boards is the one thing read whole.
    expect(detail).not.toMatch(/\bSCAN (?!json_each)/);
  });

  it('starts at a post that got its number while a slower one, timed before it, was being saved', async () => {
    await posts.append(THREAD, newPost('before', { now: T - 1 }));
    await posts.append(THREAD, newPost('quick', { now: T + 5000 }));
    await posts.append(THREAD, newPost('slow', { now: T + 1000 }));

    expect(await fromTime(T)).toEqual(ok({ seqs: [2, 3], maxSeq: 3 }));
    expect(await fromTime(T + 2000)).toEqual(ok({ seqs: [2, 3], maxSeq: 3 }));
  });

  it('finds the start reading only the posts around it, not every later post', async () => {
    const seqs = Array.from({ length: 160 }, (_, index) => index + 1);
    for (const n of seqs) await posts.append(n % 2 === 0 ? THREAD : OTHER_THREAD, newPost(`post ${n}`, { now: T + n }));
    const start = await env.DB.prepare(timeStartSQL('?1'))
      .bind(T + 120)
      .all<{ seq: number }>();

    expect(start.results).toEqual([{ seq: 120 }]);
    // The first post by time, and the hundred before it: an index row and a table row each.
    expect(start.meta.rows_read).toBeLessThanOrEqual(2 * 101 + 5);
  });
});

describe('paging under concurrent inserts', () => {
  beforeEach(async () => {
    await seedBoard();
    await seedThread(THREAD);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await posts.append(THREAD, newPost(`post ${n}`));
  });

  it('pages read_thread newest first with before while posts are appended, without repeats or gaps', async () => {
    const page = async (before: number) => (await posts.range(THREAD, { from: 1, to: before - 1, limit: 3, fromEnd: true, order: 'desc' }))._unsafeUnwrap().map((record) => record.no);
    const walk = async (before: number, seen: readonly number[]): Promise<readonly number[]> => {
      const nos = await page(before);
      await posts.append(THREAD, newPost('meanwhile'));
      const lowest = nos.at(-1);
      return lowest === undefined || lowest === 1 ? [...seen, ...nos] : walk(lowest, [...seen, ...nos]);
    };

    expect(await walk(8, [])).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it('pages list_threads new desc while threads are created, without repeats or gaps', async () => {
    for (const n of [1, 2, 3, 4, 5]) await seedThread(threadID(n), { createdAt: n });
    const order = { sort: 'new', direction: 'desc' } as const;
    const walk = async (after: { at: number; id: string } | undefined, created: number, seen: readonly string[]): Promise<readonly string[]> => {
      const rows = (await threads.list(SLUG, { order, after, limit: 3 }))._unsafeUnwrap();
      await seedThread(threadID(100 + created), { createdAt: 1000 + created });
      const kept = rows.slice(0, 2);
      const last = kept.at(-1);
      const next = [...seen, ...kept.map((row) => row.id)];
      return rows.length > 2 && last !== undefined ? walk({ at: last.createdAt, id: last.id }, created + 1, next) : next;
    };

    const seen = await walk(undefined, 0, []);

    expect(seen).toEqual([THREAD, ...[5, 4, 3, 2, 1].map(threadID)]);
  });
});

describe('migrations 0004 / 0005 on existing data', () => {
  it('backfills board activity and the title index from rows written before them', async () => {
    const db = env.MIGRATION_DB;
    const migrations = env.TEST_MIGRATIONS;
    const cut = migrations.findIndex((migration) => migration.name.startsWith('0004'));
    await applyD1Migrations(db, migrations.slice(0, cut));
    await db.batch([
      db.prepare("INSERT INTO boards (slug, title, description, created_by_principal, created_at) VALUES ('old', 'Old', '', 'a', 5), ('idle', 'Idle', '', 'a', 7)"),
      db.prepare(
        `INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, is_archived, deleted_at)
         VALUES ('${threadID(1)}', 'old', '古いスレッド', 'a', 6, 40, 1, 0, NULL), ('${threadID(2)}', 'old', '消えたスレッド', 'a', 6, 90, 1, 0, 3)`,
      ),
    ]);

    await applyD1Migrations(db, migrations);

    const activity = await db.prepare('SELECT slug, last_posted_at FROM boards ORDER BY slug').all<{ slug: string; last_posted_at: number }>();
    const indexed = await db.prepare('SELECT thread_id FROM threads_fts WHERE threads_fts MATCH \'"スレッド"\'').all<{ thread_id: string }>();
    expect(activity.results).toEqual([
      { slug: 'idle', last_posted_at: 7 },
      { slug: 'old', last_posted_at: 90 },
    ]);
    expect(indexed.results).toEqual([{ thread_id: threadID(1) }]);
  });
});
