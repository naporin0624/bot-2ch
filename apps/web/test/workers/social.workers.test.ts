import { env } from 'cloudflare:workers';
import { rankHot } from '@bot-2ch/domain/hot';
import type { BoardSlug, ThreadID, Trip } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { BOARD_ACTIVITY_SQL, createBoardActivityRepository } from '../../src/server/repositories/board-activity';
import { createCountRepository } from '../../src/server/repositories/counts';
import { createHotRepository, openThreadsSQL } from '../../src/server/repositories/hot';
import { createLatestRepository, latestSQL } from '../../src/server/repositories/latest';
import { MENTIONS_SQL } from '../../src/server/repositories/mentions';
import type { CountRepository, HotFilter, HotRepository, LatestFilter, LatestRepository, LatestRows, NewPost, PostRepository, TextMatch } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createDB } from '../../src/server/repositories/d1';
import { textMatchOf } from '../../src/server/services/search/keyword';
import { ALICE, NOW, OTHER_THREAD, resetDB, SLUG, seedBoard, seedThread, THREAD } from './seed';

const currentDB = async () => createDB(env.DB);

const THIRD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TC' as ThreadID;
const OTHER_BOARD = 'other' as BoardSlug;

const newPost = (text: string, now: number): NewPost => ({
  principal: ALICE,
  author: { name: '名無し', trip: null },
  body: { kind: 'inline', text },
  bodyChars: text.length,
  textChars: text.length,
  searchText: null,
  excerpt: text,
  replyTo: [],
  corrects: [],
  mentions: [],
  attachmentIDs: [],
  now,
});

let posts: PostRepository;
let latest: LatestRepository;
let hot: HotRepository;
let counts: CountRepository;

beforeEach(async () => {
  const db = await resetDB();
  posts = createPostRepository(db);
  latest = createLatestRepository(db);
  hot = createHotRepository(db);
  counts = createCountRepository(db);
  await seedBoard();
  await seedBoard(OTHER_BOARD);
  await seedThread(THREAD, { title: '雑談スレ' });
  await seedThread(OTHER_THREAD, { title: 'ニュース速報', board: OTHER_BOARD });
  await seedThread(THIRD, { title: '50%_off' });
});

const seqs = ({ rows }: LatestRows) => rows.map((row) => row.seq);

describe('latest posts', () => {
  beforeEach(async () => {
    await posts.append(THREAD, newPost('今日の雑談スレです', NOW));
    await posts.append(OTHER_THREAD, newPost('速報が来た', NOW + 1));
    await posts.append(THREAD, newPost('雑談の続き', NOW + 2));
    await posts.append(THIRD, newPost('hello', NOW + 3));
  });

  it('reads posts across boards newest first, below the cursor', async () => {
    expect((await latest.latest({}, undefined, 10, 2000)).map(seqs)).toEqual(ok([4, 3, 2, 1]));
    expect((await latest.latest({}, 3, 2, 2000)).map(seqs)).toEqual(ok([2, 1]));
    expect(await latest.latest({}, undefined, 1, 2000)).toEqual(
      ok({ rows: [{ seq: 4, threadID: THIRD, board: SLUG, title: '50%_off', no: 1, author: { name: '名無し', trip: null }, excerpt: 'hello', createdAt: NOW + 3 }], stopped: null }),
    );
  });

  it('narrows by board, by full text and by excerpt substring', async () => {
    expect((await latest.latest({ board: OTHER_BOARD }, undefined, 10, 2000)).map(seqs)).toEqual(ok([2]));
    expect((await latest.latest({ text: { kind: 'fullText', words: ['雑談ス'] } }, undefined, 10, 2000)).map(seqs)).toEqual(ok([1]));
    expect((await latest.latest({ text: { kind: 'fullText', words: ['雑談'] } }, 3, 10, 2000)).map(seqs)).toEqual(ok([]));
    expect((await latest.latest({ text: { kind: 'substring', words: ['雑談'], patterns: ['%雑談%'], since: NOW, newest: 1000 } }, undefined, 10, 2000)).map(seqs)).toEqual(ok([3, 1]));
    expect((await latest.latest({ text: { kind: 'substring', words: ['雑談'], patterns: ['%雑談%'], since: NOW + 1, newest: 1000 } }, undefined, 10, 2000)).map(seqs)).toEqual(ok([3]));
    expect((await latest.latest({ board: SLUG, text: { kind: 'substring', words: ['雑談'], patterns: ['%雑談%'], since: NOW, newest: 1000 } }, 3, 10, 2000)).map(seqs)).toEqual(ok([1]));
  });

  it('narrows by trip', async () => {
    await env.DB.prepare("UPDATE posts SET author_trip = 'AbCdEfGhIj' WHERE seq IN (1, 3)").run();

    expect((await latest.latest({ trip: 'AbCdEfGhIj' as Trip }, undefined, 10, 2000)).map(seqs)).toEqual(ok([3, 1]));
    expect((await latest.latest({ trip: 'AbCdEfGhIj' as Trip }, 3, 10, 2000)).map(seqs)).toEqual(ok([1]));
  });

  it('leaves out deleted posts, threads and boards', async () => {
    await env.DB.prepare('UPDATE posts SET deleted_at = 1 WHERE seq = 4').run();
    await env.DB.prepare('UPDATE threads SET deleted_at = 1 WHERE id = ?').bind(OTHER_THREAD).run();
    expect((await latest.latest({}, undefined, 10, 2000)).map(seqs)).toEqual(ok([3, 1]));

    await env.DB.prepare('UPDATE boards SET deleted_at = 1 WHERE slug = ?').bind(SLUG).run();
    expect((await latest.latest({}, undefined, 10, 2000)).map(seqs)).toEqual(ok([]));
  });
});

describe('latest posts: the query plans of the SQL the repository runs', () => {
  const planOf = async (filter: LatestFilter) => {
    const { sql, binds } = latestSQL(filter, 10, 10, 2000);
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...binds)
      .all<{ detail: string }>();
    return plan.results.map((row) => row.detail).join('\n');
  };

  it.each<[string, LatestFilter, RegExp, boolean]>([
    ['no filter walks posts newest first', {}, /SEARCH p USING INDEX posts_seq_idx \(seq<\?\)/, false],
    ['a trip filter seeks posts_author_trip_idx', { trip: 'AbCdEfGhIj' as Trip }, /SEARCH p USING INDEX posts_author_trip_idx \(author_trip=\? AND seq<\?\)/, false],
    ['a trip and a board still seek the trip', { trip: 'AbCdEfGhIj' as Trip, board: SLUG }, /SEARCH p USING INDEX posts_author_trip_idx \(author_trip=\? AND seq<\?\)/, false],
    // No index orders a board's posts by seq: the board's posts are sorted, so a board alone spends a search.
    ['a board alone sorts the board posts', { board: SLUG }, /SEARCH t USING (COVERING )?INDEX threads_board_\w+ \(board_slug=\?\)/, true],
    [
      'a short text reads the newest posts only',
      { text: { kind: 'substring', words: ['雑'], patterns: ['%雑%'], since: 0, newest: 5 } },
      /SEARCH p USING INDEX posts_seq_idx \(seq>\? AND seq<\?\)/,
      false,
    ],
    [
      'a short text in one board reads the newest posts only',
      { board: SLUG, text: { kind: 'substring', words: ['雑'], patterns: ['%雑%'], since: 0, newest: 5 } },
      /SEARCH p USING INDEX posts_seq_idx \(seq>\? AND seq<\?\)/,
      false,
    ],
    ['full text walks the index newest first', { text: { kind: 'fullText', words: ['雑談ス'] } }, /SCAN posts_fts VIRTUAL TABLE INDEX/, false],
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
  const open = async (since: number, filter: HotFilter = {}, until = NOW + 1000) =>
    (await counts.postsPerThread(since, until)).asyncAndThen((counted) => hot.open(counted, filter)).map((rows) => rankHot(rows, rows.length, 'momentum'));

  it('gives the counted threads their live titles and totals, with the count and the latest post of the window', async () => {
    await posts.append(THREAD, newPost('a', NOW + 10));
    await posts.append(THREAD, newPost('b', NOW + 11));
    await posts.append(OTHER_THREAD, newPost('c', NOW + 12));
    await posts.append(THREAD, newPost('old', NOW - 100));
    await posts.append(OTHER_THREAD, newPost('later', NOW + 21));

    expect(await open(NOW, {}, NOW + 20)).toEqual(
      ok([
        { id: THREAD, board: SLUG, title: '雑談スレ', postCount: 3, lastPostedAt: NOW + 11, count: 2 },
        { id: OTHER_THREAD, board: OTHER_BOARD, title: 'ニュース速報', postCount: 2, lastPostedAt: NOW + 12, count: 1 },
      ]),
    );
  });

  it('narrows by board and by title', async () => {
    await posts.append(THREAD, newPost('a', NOW));
    await posts.append(OTHER_THREAD, newPost('b', NOW));
    await posts.append(THIRD, newPost('c', NOW));

    expect((await open(NOW, { board: OTHER_BOARD })).map(ids)).toEqual(ok([[OTHER_THREAD, 1]]));
    expect((await open(NOW, { title: { kind: 'substring', pattern: '%雑談%' } })).map(ids)).toEqual(ok([[THREAD, 1]]));
    expect((await open(NOW, { title: { kind: 'fullText', needle: '50%_' } })).map(ids)).toEqual(ok([[THIRD, 1]]));
    expect((await open(NOW, { board: SLUG, title: { kind: 'fullText', needle: 'ニュース' } })).map(ids)).toEqual(ok([]));
  });

  it('leaves out full, archived and deleted threads, and deleted boards, even when they were counted before', async () => {
    const fourth = '01JFZ8Y3X5K7M9N0P1Q2R3S4TD' as ThreadID;
    await seedThread(fourth);
    for (const id of [THREAD, OTHER_THREAD, THIRD, fourth]) await posts.append(id, newPost('a', NOW));
    const counted = (await counts.postsPerThread(NOW, NOW))._unsafeUnwrap();
    expect((await hot.open(counted, {})).map((rows) => rows.length)).toEqual(ok(4));

    await env.DB.prepare('UPDATE threads SET post_count = 1000 WHERE id = ?').bind(THREAD).run();
    await env.DB.prepare('UPDATE threads SET is_archived = 1 WHERE id = ?').bind(THIRD).run();
    await env.DB.prepare('UPDATE threads SET deleted_at = 1 WHERE id = ?').bind(fourth).run();
    expect((await hot.open(counted, {})).map(ids)).toEqual(ok([[OTHER_THREAD, 1]]));

    await env.DB.prepare('UPDATE boards SET deleted_at = 1 WHERE slug = ?').bind(OTHER_BOARD).run();
    expect(await hot.open(counted, {})).toEqual(ok([]));
  });

  it('finds a title by a query past the 50 bytes D1 takes in a LIKE pattern', async () => {
    const long = '01JFZ8Y3X5K7M9N0P1Q2R3S4TE' as ThreadID;
    await seedThread(long, { title: 'あ'.repeat(17) });
    await posts.append(THREAD, newPost('a', NOW));
    await posts.append(long, newPost('b', NOW));

    expect((await open(NOW, { title: textMatchOf('あ'.repeat(17)) })).map(ids)).toEqual(ok([[long, 1]]));
  });

  it.each<{ readonly name: string; readonly title: TextMatch }>([
    { name: 'indexed', title: { kind: 'fullText', needle: 'abc' } },
    { name: 'short', title: { kind: 'substring', pattern: '%a%' } },
  ])('looks the counted threads up and reads no posts ($name query)', async ({ title }) => {
    const { sql, binds } = openThreadsSQL([{ id: THREAD, count: 1, lastPostedAt: NOW }], { board: SLUG, title });
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...binds)
      .all<{ detail: string }>();
    const detail = plan.results.map((row) => row.detail).join('\n');

    expect(detail).toMatch(/SEARCH t USING INDEX \S+ \(id=\?\)/);
    expect(detail).not.toMatch(/posts|SCAN t\b|SCAN b\b/);
  });
});

describe('board activity', () => {
  it('lists live boards by their activity (boards.last_posted_at, as list_boards sort bump), and counts their live threads', async () => {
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

    expect(activity.map((rows) => rows.map((row) => [row.slug, row.lastPostedAt]))).toEqual(
      ok([
        [OTHER_BOARD, NOW + 50],
        [SLUG, NOW + 9],
        ['empty', NOW - 1],
      ]),
    );
    expect((await counts.threadsPerBoard()).map((rows) => rows.toSorted((a, b) => a.threads - b.threads))).toEqual(
      ok([
        { slug: OTHER_BOARD, threads: 1 },
        { slug: SLUG, threads: 2 },
      ]),
    );
    expect(activity.map((rows) => rows[0])).toEqual(ok({ slug: OTHER_BOARD, title: 'OTHER', description: '', createdAt: NOW, lastPostedAt: NOW + 50 }));
    expect((await createBoardActivityRepository(await currentDB()).list(1)).map((rows) => rows.length)).toEqual(ok(1));
  });

  it('reads boards through boards_bump_idx, not a sort over every thread', async () => {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${BOARD_ACTIVITY_SQL}`).bind(10).all<{ detail: string }>();

    expect(plan.results.map((row) => row.detail).join('\n')).toMatch(/SCAN b USING INDEX boards_bump_idx/);
  });
});
