import { env } from 'cloudflare:workers';
import type { BoardSlug, ThreadID, Trip } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { BOARD_ACTIVITY_SQL, createBoardActivityRepository } from '../../src/server/repositories/board-activity';
import { createHotRepository, HOT_LATEST_SQL, HOT_MOMENTUM_SQL } from '../../src/server/repositories/hot';
import { createLatestRepository, latestSQL } from '../../src/server/repositories/latest';
import { MENTIONS_SQL } from '../../src/server/repositories/mentions';
import type { HotRepository, LatestFilter, LatestRepository, NewPost, PostRepository } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createDB } from '../../src/server/repositories/d1';
import { ALICE, NOW, OTHER_THREAD, resetDB, SLUG, seedBoard, seedThread, THREAD } from './seed';

const currentDB = async () => createDB(env.DB);

const THIRD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TC' as ThreadID;
const OTHER_BOARD = 'other' as BoardSlug;

const newPost = (text: string, now: number): NewPost => ({
  principal: ALICE,
  author: { name: '名無し', trip: null },
  body: { kind: 'inline', text },
  bodyChars: text.length,
  excerpt: text,
  replyTo: [],
  mentions: [],
  attachmentIDs: [],
  now,
});

let posts: PostRepository;
let latest: LatestRepository;
let hot: HotRepository;

beforeEach(async () => {
  const db = await resetDB();
  posts = createPostRepository(db);
  latest = createLatestRepository(db);
  hot = createHotRepository(db);
  await seedBoard();
  await seedBoard(OTHER_BOARD);
  await seedThread(THREAD, { title: '雑談スレ' });
  await seedThread(OTHER_THREAD, { title: 'ニュース速報', board: OTHER_BOARD });
  await seedThread(THIRD, { title: '50%_off' });
});

const seqs = (rows: readonly { readonly seq: number }[]) => rows.map((row) => row.seq);

describe('latest posts', () => {
  beforeEach(async () => {
    await posts.append(THREAD, newPost('今日の雑談スレです', NOW));
    await posts.append(OTHER_THREAD, newPost('速報が来た', NOW + 1));
    await posts.append(THREAD, newPost('雑談の続き', NOW + 2));
    await posts.append(THIRD, newPost('hello', NOW + 3));
  });

  it('reads posts across boards newest first, below the cursor', async () => {
    expect((await latest.latest({}, undefined, 10)).map(seqs)).toEqual(ok([4, 3, 2, 1]));
    expect((await latest.latest({}, 3, 2)).map(seqs)).toEqual(ok([2, 1]));
    expect(await latest.latest({}, undefined, 1)).toEqual(
      ok([{ seq: 4, threadID: THIRD, board: SLUG, title: '50%_off', no: 1, author: { name: '名無し', trip: null }, excerpt: 'hello', createdAt: NOW + 3 }]),
    );
  });

  it('narrows by board, by full text and by excerpt substring', async () => {
    expect((await latest.latest({ board: OTHER_BOARD }, undefined, 10)).map(seqs)).toEqual(ok([2]));
    expect((await latest.latest({ text: { kind: 'fullText', phrase: '"雑談ス"' } }, undefined, 10)).map(seqs)).toEqual(ok([1]));
    expect((await latest.latest({ text: { kind: 'fullText', phrase: '"雑談"' } }, 3, 10)).map(seqs)).toEqual(ok([]));
    expect((await latest.latest({ text: { kind: 'substring', pattern: '%雑談%', since: NOW } }, undefined, 10)).map(seqs)).toEqual(ok([3, 1]));
    expect((await latest.latest({ text: { kind: 'substring', pattern: '%雑談%', since: NOW + 1 } }, undefined, 10)).map(seqs)).toEqual(ok([3]));
    expect((await latest.latest({ board: SLUG, text: { kind: 'substring', pattern: '%雑談%', since: NOW } }, 3, 10)).map(seqs)).toEqual(ok([1]));
  });

  it('narrows by trip', async () => {
    await env.DB.prepare("UPDATE posts SET author_trip = 'AbCdEfGhIj' WHERE seq IN (1, 3)").run();

    expect((await latest.latest({ trip: 'AbCdEfGhIj' as Trip }, undefined, 10)).map(seqs)).toEqual(ok([3, 1]));
    expect((await latest.latest({ trip: 'AbCdEfGhIj' as Trip }, 3, 10)).map(seqs)).toEqual(ok([1]));
  });

  it('leaves out deleted posts, threads and boards', async () => {
    await env.DB.prepare('UPDATE posts SET deleted_at = 1 WHERE seq = 4').run();
    await env.DB.prepare('UPDATE threads SET deleted_at = 1 WHERE id = ?').bind(OTHER_THREAD).run();
    expect((await latest.latest({}, undefined, 10)).map(seqs)).toEqual(ok([3, 1]));

    await env.DB.prepare('UPDATE boards SET deleted_at = 1 WHERE slug = ?').bind(SLUG).run();
    expect((await latest.latest({}, undefined, 10)).map(seqs)).toEqual(ok([]));
  });
});

describe('latest posts: the query plans of the SQL the repository runs', () => {
  const planOf = async (filter: LatestFilter) => {
    const { sql, params } = latestSQL(filter, 10, 10);
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ detail: string }>();
    return plan.results.map((row) => row.detail).join('\n');
  };

  it.each<[string, LatestFilter, RegExp, boolean]>([
    ['no filter walks posts newest first', {}, /SEARCH p USING INDEX posts_seq_idx \(seq<\?\)/, false],
    ['a trip filter seeks posts_author_trip_idx', { trip: 'AbCdEfGhIj' as Trip }, /SEARCH p USING INDEX posts_author_trip_idx \(author_trip=\? AND seq<\?\)/, false],
    ['a trip and a board still seek the trip', { trip: 'AbCdEfGhIj' as Trip, board: SLUG }, /SEARCH p USING INDEX posts_author_trip_idx \(author_trip=\? AND seq<\?\)/, false],
    // No index orders a board's posts by seq: the board's posts are sorted, so a board alone spends a search.
    ['a board alone sorts the board posts', { board: SLUG }, /SEARCH t USING (COVERING )?INDEX threads_board_\w+ \(board_slug=\?\)/, true],
    ['full text sorts the matches (rate limited)', { text: { kind: 'fullText', phrase: '"雑談ス"' } }, /SCAN f VIRTUAL TABLE INDEX/, true],
  ])('%s', async (_name, filter, expected, sorts) => {
    const plan = await planOf(filter);

    expect(plan).toMatch(expected);
    expect(plan.includes('USE TEMP B-TREE FOR ORDER BY')).toBe(sorts);
  });
});

describe('mentions: the query plan of the SQL the repository runs', () => {
  it('pages on the primary key (trip, seq), then joins the post, thread and board by key', async () => {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${MENTIONS_SQL}`).bind('AbCdEfGhIj', 0, 9, 10).all<{ detail: string }>();
    const detail = plan.results.map((row) => row.detail).join('\n');

    expect(detail).toMatch(/SEARCH m USING (COVERING )?INDEX sqlite_autoindex_post_mentions_1 \(trip=\? AND seq>\? AND seq<\?\)/);
    expect(detail).not.toMatch(/SCAN|TEMP B-TREE/);
  });
});

describe('hot threads', () => {
  const ids = (rows: readonly { readonly id: string; readonly count: number }[]) => rows.map((row) => [row.id, row.count]);
  const window = (since: number, until = NOW + 1000) => ({ since, until });

  it('counts the live posts in the window and ranks momentum by count, latest post in the window, then id', async () => {
    await posts.append(THREAD, newPost('a', NOW + 10));
    await posts.append(THREAD, newPost('b', NOW + 11));
    await posts.append(OTHER_THREAD, newPost('c', NOW + 12));
    await posts.append(THIRD, newPost('d', NOW + 12));
    await posts.append(THREAD, newPost('old', NOW - 100));

    expect((await hot.hot(window(NOW), 'momentum', undefined, 10)).map(ids)).toEqual(
      ok([
        [THREAD, 2],
        [THIRD, 1],
        [OTHER_THREAD, 1],
      ]),
    );
    expect(await hot.hot(window(NOW), 'momentum', undefined, 1)).toEqual(ok([{ id: THREAD, board: SLUG, title: '雑談スレ', postCount: 3, lastPostedAt: NOW + 11, count: 2 }]));
  });

  it('ranks latest by the latest post in the window, then id, whatever the count', async () => {
    await posts.append(THREAD, newPost('a', NOW + 10));
    await posts.append(THREAD, newPost('b', NOW + 11));
    await posts.append(OTHER_THREAD, newPost('c', NOW + 12));
    await posts.append(THIRD, newPost('d', NOW + 12));

    expect((await hot.hot(window(NOW), 'latest', undefined, 10)).map((rows) => rows.map((row) => [row.id, row.lastPostedAt]))).toEqual(
      ok([
        [THIRD, NOW + 12],
        [OTHER_THREAD, NOW + 12],
        [THREAD, NOW + 11],
      ]),
    );
  });

  it('leaves out posts after the window end, so a later post neither counts nor moves a thread', async () => {
    await posts.append(THREAD, newPost('a', NOW + 10));
    await posts.append(OTHER_THREAD, newPost('b', NOW + 20));
    await posts.append(THREAD, newPost('later', NOW + 21));
    await posts.append(THREAD, newPost('later', NOW + 22));

    expect((await hot.hot(window(NOW, NOW + 20), 'momentum', undefined, 10)).map(ids)).toEqual(
      ok([
        [OTHER_THREAD, 1],
        [THREAD, 1],
      ]),
    );
    expect((await hot.hot(window(NOW, NOW + 20), 'latest', undefined, 10)).map((rows) => rows.map((row) => [row.id, row.lastPostedAt]))).toEqual(
      ok([
        [OTHER_THREAD, NOW + 20],
        [THREAD, NOW + 10],
      ]),
    );
  });

  it.each([
    {
      sort: 'momentum',
      after: { kind: 'momentum', count: 2, lastPostedAt: NOW + 11, id: THREAD },
      expected: [THIRD, OTHER_THREAD],
    },
    { sort: 'momentum', after: { kind: 'momentum', count: 1, lastPostedAt: NOW + 12, id: THIRD }, expected: [OTHER_THREAD] },
    { sort: 'momentum', after: { kind: 'momentum', count: 1, lastPostedAt: NOW + 12, id: OTHER_THREAD }, expected: [] },
    { sort: 'latest', after: { kind: 'latest', lastPostedAt: NOW + 12, id: THIRD }, expected: [OTHER_THREAD, THREAD] },
    { sort: 'latest', after: { kind: 'latest', lastPostedAt: NOW + 12, id: OTHER_THREAD }, expected: [THREAD] },
    { sort: 'latest', after: { kind: 'latest', lastPostedAt: NOW + 11, id: THREAD }, expected: [] },
  ] as const)('$sort reads strictly beyond the cursor key $after.id', async ({ sort, after, expected }) => {
    await posts.append(THREAD, newPost('a', NOW + 10));
    await posts.append(THREAD, newPost('b', NOW + 11));
    await posts.append(OTHER_THREAD, newPost('c', NOW + 12));
    await posts.append(THIRD, newPost('d', NOW + 12));

    expect((await hot.hot(window(NOW), sort, after, 10)).map((rows) => rows.map((row) => row.id))).toEqual(ok(expected));
  });

  it.each(['momentum', 'latest'] as const)('%s narrows by board and by title', async (sort) => {
    await posts.append(THREAD, newPost('a', NOW));
    await posts.append(OTHER_THREAD, newPost('b', NOW));
    await posts.append(THIRD, newPost('c', NOW));

    expect((await hot.hot({ ...window(NOW), board: OTHER_BOARD }, sort, undefined, 10)).map(ids)).toEqual(ok([[OTHER_THREAD, 1]]));
    expect((await hot.hot({ ...window(NOW), titlePattern: '%雑談%' }, sort, undefined, 10)).map(ids)).toEqual(ok([[THREAD, 1]]));
    expect((await hot.hot({ ...window(NOW), titlePattern: '%50\\%\\_%' }, sort, undefined, 10)).map(ids)).toEqual(ok([[THIRD, 1]]));
  });

  it('leaves out deleted posts, full, archived and deleted threads, and deleted boards', async () => {
    await posts.append(THREAD, newPost('a', NOW));
    await posts.append(THREAD, newPost('b', NOW + 1));
    await posts.append(OTHER_THREAD, newPost('c', NOW));
    await posts.append(THIRD, newPost('d', NOW));
    await env.DB.prepare('UPDATE posts SET deleted_at = 1 WHERE seq = 2').run();
    expect(await hot.hot(window(NOW), 'latest', undefined, 1)).toEqual(ok([{ id: THIRD, board: SLUG, title: '50%_off', postCount: 1, lastPostedAt: NOW, count: 1 }]));
    expect((await hot.hot(window(NOW), 'momentum', undefined, 10)).map(ids)).toEqual(
      ok([
        [THIRD, 1],
        [OTHER_THREAD, 1],
        [THREAD, 1],
      ]),
    );

    await env.DB.prepare('UPDATE threads SET post_count = 1000 WHERE id = ?').bind(THREAD).run();
    await env.DB.prepare('UPDATE threads SET is_archived = 1 WHERE id = ?').bind(THIRD).run();
    expect((await hot.hot(window(NOW), 'momentum', undefined, 10)).map(ids)).toEqual(ok([[OTHER_THREAD, 1]]));

    await env.DB.prepare('UPDATE boards SET deleted_at = 1 WHERE slug = ?').bind(OTHER_BOARD).run();
    expect(await hot.hot(window(NOW), 'latest', undefined, 10)).toEqual(ok([]));
  });

  it.each([
    ['momentum', HOT_MOMENTUM_SQL],
    ['latest', HOT_LATEST_SQL],
  ])('%s ranks the window from the live-post index alone', async (_sort, sql) => {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(NOW, NOW + 10, null, null, 1, NOW, THREAD, 10)
      .all<{ detail: string }>();
    const detail = plan.results.map((row) => row.detail).join('\n');

    expect(detail).toMatch(/SEARCH posts USING COVERING INDEX posts_created_idx \(created_at>\? AND created_at<\?\)/);
    expect(detail).not.toMatch(/SCAN posts|SCAN t\b|SCAN threads/);
  });
});

describe('board activity', () => {
  it('lists live boards by their activity (boards.last_posted_at, as list_boards sort bump), with the live thread count', async () => {
    await seedBoard('gone', { deletedAt: 1, lastPostedAt: NOW + 500 });
    await seedBoard('empty', { createdAt: NOW - 5 });
    await env.DB.prepare('UPDATE threads SET last_posted_at = ?1 WHERE id = ?2')
      .bind(NOW + 50, OTHER_THREAD)
      .run();
    await env.DB.prepare('UPDATE threads SET last_posted_at = ?1 WHERE id = ?2')
      .bind(NOW + 9, THIRD)
      .run();
    await seedThread('01JFZ8Y3X5K7M9N0P1Q2R3S4TD', { board: 'empty', lastPostedAt: NOW - 1, deletedAt: 1 });

    const activity = await createBoardActivityRepository(await currentDB()).list(10);

    expect(activity.map((rows) => rows.map((row) => [row.board.slug, row.threadCount, row.board.lastPostedAt]))).toEqual(
      ok([
        [OTHER_BOARD, 1, NOW + 50],
        [SLUG, 2, NOW + 9],
        ['empty', 0, NOW - 1],
      ]),
    );
    expect(activity.map((rows) => rows[0]?.board)).toEqual(ok({ slug: OTHER_BOARD, title: 'OTHER', description: '', createdAt: NOW, lastPostedAt: NOW + 50 }));
    expect((await createBoardActivityRepository(await currentDB()).list(1)).map((rows) => rows.length)).toEqual(ok(1));
  });

  it('reads boards through boards_bump_idx, not a sort over every thread', async () => {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${BOARD_ACTIVITY_SQL}`).bind(10).all<{ detail: string }>();

    expect(plan.results.map((row) => row.detail).join('\n')).toMatch(/SCAN b USING INDEX boards_bump_idx/);
  });
});
