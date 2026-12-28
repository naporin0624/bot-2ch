import type { BoardSlug, EpochMillis, PostNo, Trip } from '@bot-2ch/domain/model';
import { env } from 'cloudflare:workers';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDB } from '../../src/server/repositories/d1';
import { createModerationRepository } from '../../src/server/repositories/moderation';
import type { ModerationRepository, NewPost, PostRepository, SearchRepository, ThreadMove, ThreadRepository } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createQuestionRepository } from '../../src/server/repositories/questions';
import { createSearchRepository } from '../../src/server/repositories/search';
import { createThreadDigestRepository } from '../../src/server/repositories/thread-digests';
import { createThreadRepository } from '../../src/server/repositories/threads';
import { ALICE, OTHER_THREAD, resetDB, SLUG, seedBoard, seedThread, THREAD } from './seed';

// thread_moves: a move is one batch, so the board, the record and both boards' last_posted_at change together.

const DEV = 'dev' as BoardSlug;
const MISC = 'misc' as BoardSlug;
const AT = 90 as EpochMillis;
const TRIP = 'AbCdEfGhIj' as Trip;
const MOVE: ThreadMove = { threadID: THREAD, from: SLUG, to: DEV, reason: 'dev talk' };
const BACK: ThreadMove = { threadID: THREAD, from: DEV, to: SLUG, reason: 'back' };

let moderation: ModerationRepository;
let posts: PostRepository;
let search: SearchRepository;
let threads: ThreadRepository;

const post = (text: string, now: number): NewPost => ({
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
  now: now as EpochMillis,
});

const move = async (request: ThreadMove = MOVE) => moderation.moveThread(request, ALICE, AT);
const moved = async (request: ThreadMove = MOVE): Promise<number> => {
  const id = (await move(request))._unsafeUnwrap();
  expect(id).toEqual(expect.any(Number));
  return id as number;
};

const threadRow = async (id: string = THREAD) =>
  env.DB.prepare('SELECT board_slug, post_count, created_at, last_posted_at, deleted_at FROM threads WHERE id = ?')
    .bind(id)
    .first<{ board_slug: string; post_count: number; created_at: number; last_posted_at: number; deleted_at: number | null }>();
const history = async () => (await env.DB.prepare('SELECT * FROM thread_moves ORDER BY id').all()).results;
const boardActivity = async () => {
  const { results } = await env.DB.prepare('SELECT slug, last_posted_at FROM boards ORDER BY slug').all<{ slug: string; last_posted_at: number }>();
  return Object.fromEntries(results.map((row) => [row.slug, row.last_posted_at]));
};
// Above every thread's maximum, as two posts committed out of clock order leave it: a recompute would lower it.
const raiseBoards = async () => env.DB.prepare('UPDATE boards SET last_posted_at = 60').run();
const embedStates = async () =>
  (await env.DB.prepare('SELECT thread_id, no, embed_state, embed_attempts, embed_after FROM posts ORDER BY thread_id, no').all<{ thread_id: string; no: number; embed_state: string }>()).results;

beforeEach(async () => {
  const db = await resetDB();
  moderation = createModerationRepository(db);
  posts = createPostRepository(db);
  search = createSearchRepository(db);
  threads = createThreadRepository(db);
  await seedBoard(SLUG, { createdAt: 1 });
  await seedBoard(DEV, { createdAt: 2 });
  await seedThread(THREAD, { createdAt: 10, lastPostedAt: 50 });
  await seedThread(OTHER_THREAD, { createdAt: 11, lastPostedAt: 30 });
  for (const text of ['今日の雑談スレです', 'second', 'third']) await posts.append(THREAD, post(text, 50));
});

describe('moveThread', () => {
  it('moves the thread and records it', async () => {
    const id = await moved();

    expect((await threadRow())?.board_slug).toBe('dev');
    expect(await history()).toEqual([{ id, thread_id: THREAD, from_board: 'news', to_board: 'dev', reason: 'dev talk', moved_by: ALICE, moved_at: 90 }]);
  });

  it('leaves post_count, created_at and last_posted_at of the thread as they were', async () => {
    await moved();

    expect(await threadRow()).toEqual({ board_slug: 'dev', post_count: 3, created_at: 10, last_posted_at: 50, deleted_at: null });
  });

  it('recomputes both boards: news falls to 30, dev rises to 50', async () => {
    expect(await boardActivity()).toEqual({ dev: 2, news: 50 });

    await moved();

    expect(await boardActivity()).toEqual({ dev: 50, news: 30 });
  });

  it('counts a deleted thread left behind, as the 0005 formula does', async () => {
    await env.DB.prepare('UPDATE threads SET deleted_at = 3, last_posted_at = 40 WHERE id = ?').bind(OTHER_THREAD).run();

    await moved();

    expect(await boardActivity()).toEqual({ dev: 50, news: 40 });
  });

  it('lets an emptied board fall back to its created_at', async () => {
    await moved();
    await moved({ ...MOVE, threadID: OTHER_THREAD });

    expect(await boardActivity()).toEqual({ dev: 50, news: 1 });
  });

  it('lets a delete that follows name the board the thread went to', async () => {
    await move();

    expect(await moderation.deleteThread(THREAD, 'spam', ALICE, AT)).toEqual(ok(DEV));
  });

  it('gives a later move a larger number', async () => {
    const first = await moved();
    const second = await moved(BACK);

    expect(second).toBeGreaterThan(first);
    expect((await history()).map((row) => row.id)).toEqual([first, second]);
    expect(await boardActivity()).toEqual({ dev: 2, news: 50 });
  });

  it('records one move when the same request is sent again', async () => {
    const id = await moved();
    await env.DB.prepare("UPDATE posts SET embed_state = 'embedded'").run();
    await raiseBoards();
    const before = [await threadRow(), await boardActivity(), await embedStates()];

    expect(await move()).toEqual(ok(null));

    expect((await history()).map((row) => row.id)).toEqual([id]);
    expect([await threadRow(), await boardActivity(), await embedStates()]).toEqual(before);
  });

  it('moves nothing and records nothing when `to` is the board the thread is on', async () => {
    await env.DB.prepare("UPDATE posts SET embed_state = 'embedded'").run();
    await raiseBoards();
    const before = [await threadRow(), await boardActivity(), await embedStates()];

    expect(await move({ ...MOVE, to: SLUG })).toEqual(ok(null));

    expect(await history()).toEqual([]);
    expect([await threadRow(), await boardActivity(), await embedStates()]).toEqual(before);
  });

  it.each([
    ['a deleted thread', `UPDATE threads SET deleted_at = 3 WHERE id = '${THREAD}'`, MOVE],
    ['a deleted destination', "UPDATE boards SET deleted_at = 3 WHERE slug = 'dev'", MOVE],
    ['a missing destination', "UPDATE boards SET title = 't' WHERE slug = 'dev'", { ...MOVE, to: 'nowhere' as BoardSlug }],
    [
      'a thread that is no longer on `from`',
      "INSERT INTO boards (slug, title, description, created_by_principal, created_at, last_posted_at) VALUES ('misc', 'MISC', '', 'admin', 3, 60)",
      { ...MOVE, from: MISC },
    ],
  ] as const)('moves nothing and records nothing for %s', async (_name, arrange, request) => {
    await env.DB.prepare("UPDATE posts SET embed_state = 'embedded'").run();
    await raiseBoards();
    // A one-row write just before: a changes() that the batch's own UPDATE did not reset would record a move.
    await env.DB.prepare(arrange).run();
    const before = [await threadRow(), await boardActivity(), await embedStates()];

    expect(await move(request)).toEqual(ok(null));

    expect(await history()).toEqual([]);
    expect([await threadRow(), await boardActivity(), await embedStates()]).toEqual(before);
  });

  it.each(['the move first', 'delete_board first'])('leaves no live thread on a deleted board when it races delete_board of the destination, %s', async (order) => {
    const run = async () => {
      const deletion = () => moderation.deleteBoard(DEV, 'closed', ALICE, AT);
      if (order === 'the move first') return Promise.all([move(), deletion()]);
      const [deleted, result] = await Promise.all([deletion(), move()]);
      return [result, deleted] as const;
    };

    const [result, deleted] = await run();

    const number = result._unsafeUnwrap();
    const row = await threadRow();
    const orphans = await env.DB.prepare('SELECT t.id FROM threads t JOIN boards b ON b.slug = t.board_slug WHERE t.deleted_at IS NULL AND b.deleted_at IS NOT NULL').all();
    expect(orphans.results).toEqual([]);
    expect({ board: row?.board_slug, deletedAt: row?.deleted_at, taken: deleted._unsafeUnwrap(), moves: (await history()).length }).toEqual(
      number === null ? { board: 'news', deletedAt: null, taken: [], moves: 0 } : { board: 'dev', deletedAt: AT, taken: [THREAD], moves: 1 },
    );
  });

  it.each(['the move first', 'the post first'])('keeps a post written during the move and bumps the new board, %s', async (order) => {
    const append = () => posts.append(THREAD, post('during', 100));
    const run = async () => {
      if (order === 'the move first') return Promise.all([move(), append()]);
      const [appended, result] = await Promise.all([append(), move()]);
      return [result, appended] as const;
    };

    const [result, appended] = await run();

    expect(result._unsafeUnwrap()).toEqual(expect.any(Number));
    expect(appended).toEqual(ok({ kind: 'appended', no: 4 as PostNo }));
    expect(await threadRow()).toEqual({ board_slug: 'dev', post_count: 4, created_at: 10, last_posted_at: 100, deleted_at: null });
    expect(await boardActivity()).toEqual({ dev: 100, news: 30 });
  });

  it('lets search and list_threads find the thread under dev and not under news', async () => {
    const hits = async (board: BoardSlug) =>
      (await search.fullText({ words: ['雑談ス'] }, { board }, { sort: 'relevance', limit: 10, window: 1000, checked: 2000 })).map(({ rows }) => rows.map((row) => row.threadID));
    const listed = async (board: BoardSlug) => (await threads.list(board, { order: { sort: 'bump', direction: 'desc' }, limit: 10 })).map((rows) => rows.map((row) => row.id));
    expect([await hits(SLUG), await hits(DEV)]).toEqual([ok([THREAD]), ok([])]);

    await moved();

    expect([await hits(SLUG), await hits(DEV)]).toEqual([ok([]), ok([THREAD])]);
    expect([await listed(SLUG), await listed(DEV)]).toEqual([ok([OTHER_THREAD]), ok([THREAD])]);
  });

  it('keeps the digest of the thread as it was', async () => {
    const digests = createThreadDigestRepository(createDB(env.DB));
    const digest = { threadID: THREAD, replaces: 0, coversTo: 3 as PostNo, body: 'text >>1', sources: [1 as PostNo], author: { name: 'bot', trip: TRIP }, principal: ALICE, createdAt: AT };
    expect(await digests.insert(digest, 20)).toEqual(ok({ version: 1, deleted: [] }));
    const read = async () => [await digests.read(THREAD, 'current'), await digests.statusOf([THREAD]), await digests.versionsOf(THREAD)];
    const before = await read();

    await moved();

    expect(await read()).toEqual(before);
    expect(before[0]).toEqual(ok(expect.objectContaining({ version: 1, body: 'text >>1' })));
  });

  it('lists an open question of the thread under dev and not under news', async () => {
    const questions = createQuestionRepository(createDB(env.DB));
    await posts.append(THREAD, { ...post('which?', 50), question: true });
    const open = async (board: BoardSlug) => (await questions.listOpen({ board }, undefined, 10)).map((rows) => rows.map((row) => [row.threadID, row.no, row.board]));
    expect([await open(SLUG), await open(DEV)]).toEqual([ok([[THREAD, 4, SLUG]]), ok([])]);

    await moved();

    expect([await open(SLUG), await open(DEV)]).toEqual([ok([]), ok([[THREAD, 4, DEV]])]);
  });

  it('names dev as the board of a moved answer in the question it answers', async () => {
    const questions = createQuestionRepository(createDB(env.DB));
    await posts.append(OTHER_THREAD, { ...post('which?', 30), question: true });
    await questions.link({ threadID: OTHER_THREAD, no: 1 as PostNo }, { threadID: THREAD, no: 2 as PostNo }, { trip: TRIP, principal: ALICE, now: AT });
    const answeredOn = async () =>
      (await posts.require(OTHER_THREAD, 1 as PostNo)).map(({ state }) => (state.kind === 'visible' && state.question?.kind === 'answered' ? state.question.answeredBy.map((ref) => ref.board) : []));
    expect(await answeredOn()).toEqual(ok([SLUG]));

    await moved();

    expect(await answeredOn()).toEqual(ok([DEV]));
  });

  it('records the move and marks every live post of the thread for indexing again, leaving a deleted one alone', async () => {
    await posts.append(OTHER_THREAD, post('elsewhere', 30));
    await posts.append(THREAD, post('fourth', 50));
    await env.DB.prepare("UPDATE posts SET embed_state = 'embedded'").run();
    await moderation.deletePost(THREAD, 2 as PostNo, 'spam', ALICE, AT);
    await env.DB.prepare("UPDATE posts SET embed_state = 'abandoned' WHERE thread_id = ? AND no = 3").bind(THREAD).run();

    const id = await moved();

    expect((await history()).map((row) => row.id)).toEqual([id]);
    expect((await embedStates()).map((row) => [row.thread_id, row.no, row.embed_state])).toEqual([
      [THREAD, 1, 'pending'],
      [THREAD, 2, 'removing'],
      [THREAD, 3, 'pending'],
      [THREAD, 4, 'pending'],
      [OTHER_THREAD, 1, 'embedded'],
    ]);
  });
});
