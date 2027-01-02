import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { PostNo, Trip } from '@bot-2ch/domain/model';
import { EMBED_GRACE_MS, fx, transition } from '@bot-2ch/domain/post-embedding';
import type { PostEmbedding } from '@bot-2ch/domain/post-embedding';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DB } from '../../src/server/repositories/d1';
import { createBoardRepository } from '../../src/server/repositories/boards';
import { createEmbeddingRepository, LIST_PENDING_SQL, LIST_REMOVING_SQL, MARK_SQL } from '../../src/server/repositories/embeddings';
import { createModerationRepository } from '../../src/server/repositories/moderation';
import type { BodyStore, NewPost, SemanticIndex } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createSearchRepository } from '../../src/server/repositories/search';
import { createEmbeddingService } from '../../src/server/services/embedding';
import { fakeSemanticIndex } from '../../src/server/services/embedding.fixture';
import { createSearchService } from '../../src/server/services/search';
import type { SearchInput } from '../../src/server/services/types';
import { RE_EMBED_SQL } from './re-embed-sql';
import { ALICE, NOW, OTHER_THREAD, resetDB, seedAttachment, seedBoard, seedThread, SLUG, THREAD } from './seed';

// The embed_* columns on D1: the triggers against the domain transition, the work lists, and semantic search over them.

const TRIP = 'AbCdEfGh_-' as Trip;
const FAR = Date.now() + 10 * EMBED_GRACE_MS;
const no = (n: number) => n as PostNo;

const newPost = (text: string, fields: Partial<NewPost> = {}): NewPost => ({
  principal: ALICE,
  author: { name: 'a', trip: null },
  body: { kind: 'inline', text },
  bodyChars: text.length,
  textChars: text.length,
  searchText: null,
  excerpt: text.slice(0, 280),
  replyTo: [],
  corrects: [],
  mentions: [],
  attachmentIDs: [],
  now: NOW,
  ...fields,
});

let db: DB;
beforeEach(async () => {
  db = await resetDB();
  await seedBoard();
  await seedBoard('misc');
  await seedThread(THREAD);
  await seedThread(OTHER_THREAD, { board: 'misc' });
});

const write = async (text: string, fields: Partial<NewPost> = {}, thread = THREAD) => (await createPostRepository(db).append(thread, newPost(text, fields)))._unsafeUnwrap();

type Columns = { readonly embed_state: string; readonly embed_attempts: number; readonly embed_after: number };
const columnsOf = async (n: number, thread: string = THREAD): Promise<Columns> => {
  const row = await env.DB.prepare('SELECT embed_state, embed_attempts, embed_after FROM posts WHERE thread_id = ? AND no = ?').bind(thread, n).first<Columns>();
  if (row === null) throw new Error(`no post ${n}`);
  return row;
};
const put = async (state: PostEmbedding, after = 0) =>
  env.DB.prepare('UPDATE posts SET embed_state = ?, embed_attempts = ?, embed_after = ?')
    .bind(state.kind, state.kind === 'pending' ? state.attempts : 0, after)
    .run();
const stateOf = ({ embed_state, embed_attempts }: Columns) => [embed_state, embed_attempts];
const expected = (state: PostEmbedding) => [state.kind, state.kind === 'pending' ? state.attempts : 0];

const STATES: readonly PostEmbedding[] = [{ kind: 'pending', attempts: 0 }, { kind: 'pending', attempts: 3 }, { kind: 'embedded' }, { kind: 'abandoned' }, { kind: 'removing' }, { kind: 'removed' }];

const CHANGES = [
  ['moving its thread', 'moved', `UPDATE threads SET board_slug = 'misc' WHERE id = '${THREAD}'`],
  ['deleting it', 'deleted', `UPDATE posts SET deleted_at = 1 WHERE thread_id = '${THREAD}'`],
  ['deleting its thread', 'deleted', `UPDATE threads SET deleted_at = 1 WHERE id = '${THREAD}'`],
  ['deleting its board', 'deleted', `UPDATE boards SET deleted_at = 1 WHERE slug = '${SLUG}'`],
] as const;

/** A promise the test itself resolves. */
const latch = () => {
  const waiting: (() => void)[] = [];
  const promise = new Promise<void>((resolve) => waiting.push(resolve));
  return { promise, resolve: () => waiting.forEach((go) => go()) };
};

describe('triggers', () => {
  it('a new post is to be embedded at once', async () => {
    await write('x');

    expect(await columnsOf(1)).toEqual({ embed_state: 'pending', embed_attempts: 0, embed_after: 0 });
  });

  describe.each(CHANGES)('%s', (_name, kind, sql) => {
    it.each(STATES)('is the domain transition from $kind, and waits out the grace unless the post is already deleted', async (state) => {
      await write('x');
      await put(state, 5);
      const next = transition(state, { kind });
      const before = Date.now();

      await env.DB.prepare(sql).run();

      const row = await columnsOf(1);
      expect(stateOf(row)).toEqual(expected(next));
      const [least, most] = state.kind === 'removing' || state.kind === 'removed' ? [5, 5] : [before + EMBED_GRACE_MS, before + EMBED_GRACE_MS + 60_000];
      expect(row.embed_after).toBeGreaterThanOrEqual(least);
      expect(row.embed_after).toBeLessThanOrEqual(most);
    });

    it('always moves embed_after on, so a mark read before never holds', async () => {
      await write('x');
      await put({ kind: 'embedded' }, FAR);

      await env.DB.prepare(sql).run();

      expect((await columnsOf(1)).embed_after).toBe(FAR + 1);
    });
  });

  it('leaves the posts of other threads and boards alone', async () => {
    await write('x');
    await write('y', {}, OTHER_THREAD);
    await put({ kind: 'embedded' });

    for (const [, , sql] of CHANGES) await env.DB.prepare(sql).run();

    expect(await columnsOf(1, OTHER_THREAD)).toEqual({ embed_state: 'embedded', embed_attempts: 0, embed_after: 0 });
  });

  it('writing the same board again changes nothing', async () => {
    await write('x');
    await put({ kind: 'embedded' });

    await env.DB.prepare(`UPDATE threads SET board_slug = '${SLUG}', title = 'new' WHERE id = '${THREAD}'`).run();

    expect((await columnsOf(1)).embed_state).toBe('embedded');
  });

  it('run for the deletions the moderation repository makes', async () => {
    await write('x');
    await write('y', {}, OTHER_THREAD);
    const moderation = createModerationRepository(db);

    (await moderation.deletePost(THREAD, no(1), 'r', ALICE, NOW))._unsafeUnwrap();

    expect((await columnsOf(1)).embed_state).toBe('removing');
    expect((await columnsOf(1, OTHER_THREAD)).embed_state).toBe('pending');
  });
});

it('the migration leaves posts deleted before it out, and takes every other one in', async () => {
  const cut = env.TEST_MIGRATIONS.findIndex((migration) => migration.name.endsWith('_post_embedding.sql'));
  expect(cut).toBeGreaterThan(0);
  const at = env.MIGRATION_DB;
  await applyD1Migrations(at, env.TEST_MIGRATIONS.slice(0, cut));
  const board = (slug: string, deletedAt: number | null) =>
    at.prepare("INSERT INTO boards (slug, title, description, created_by_principal, created_at, deleted_at) VALUES (?, 'B', '', 'a', 1, ?)").bind(slug, deletedAt);
  const thread = (id: string, slug: string, deletedAt: number | null) =>
    at.prepare("INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, deleted_at) VALUES (?, ?, 't', 'a', 1, 1, 1, ?)").bind(id, slug, deletedAt);
  const post = (id: string, seq: number, deletedAt: number | null) =>
    at
      .prepare("INSERT INTO posts (thread_id, no, seq, author_name, principal, body_inline, body_chars, excerpt, created_at, deleted_at) VALUES (?1, ?2, ?2, 'a', 'w', 'x', 1, 'x', 1, ?3)")
      .bind(id, seq, deletedAt);
  await at.batch([
    board('live', null),
    board('gone', 1),
    thread('A', 'live', null),
    thread('B', 'live', 1),
    thread('C', 'gone', null),
    post('A', 1, null),
    post('A', 2, 1),
    post('B', 3, null),
    post('C', 4, null),
  ]);

  await applyD1Migrations(at, env.TEST_MIGRATIONS);

  const { results } = await at.prepare('SELECT seq, embed_state FROM posts ORDER BY seq').all<{ seq: number; embed_state: string }>();
  expect(results.map((row) => row.embed_state)).toEqual(['pending', 'removed', 'removed', 'removed']);
});

describe('embedding everything again after the index was replaced', () => {
  it.each(STATES)('takes a post that is $kind in again after the grace, unless it is deleted', async (state) => {
    await write('x');
    await put(state, 5);
    const before = Date.now();

    await env.DB.prepare(RE_EMBED_SQL).run();

    const row = await columnsOf(1);
    const deleted = state.kind === 'removing' || state.kind === 'removed';
    expect(stateOf(row)).toEqual(deleted ? expected(state) : ['pending', 0]);
    const [least, most] = deleted ? [5, 5] : [before + EMBED_GRACE_MS, before + EMBED_GRACE_MS + 60_000];
    expect(row.embed_after).toBeGreaterThanOrEqual(least);
    expect(row.embed_after).toBeLessThanOrEqual(most);
  });

  it.each([0, FAR])('refuses the late mark of a worker that read the post before (embed_after %i)', async (after) => {
    await write('x');
    await put({ kind: 'pending', attempts: 0 }, after);
    const rows = createEmbeddingRepository(db);
    const read = (await rows.listPending(FAR, 10))._unsafeUnwrap();
    expect(read).toHaveLength(1);

    await env.DB.prepare(RE_EMBED_SQL).run();
    (await rows.mark(read.map((row) => ({ row, next: { kind: 'embedded' }, after: row.after }))))._unsafeUnwrap();

    expect((await columnsOf(1)).embed_state).toBe('pending');
  });
});

describe('createEmbeddingRepository', () => {
  it('reads what a post is embedded from', async () => {
    await write('one', { author: { name: 'a', trip: TRIP }, now: NOW + 1 });
    await write('```ui\n{}\n```', { searchText: 'a summary' });
    await write('', { body: { kind: 'r2', key: 'bodies/long', bytes: 1, quota: { quotaBytes: 1 } }, excerpt: 'cut' });
    const rows = createEmbeddingRepository(db);

    expect((await rows.findPending({ threadID: THREAD, no: no(1) }, NOW))._unsafeUnwrap()).toEqual({
      threadID: THREAD,
      no: 1,
      embedding: { kind: 'pending', attempts: 0 },
      after: 0,
      board: SLUG,
      title: 't',
      trip: TRIP,
      createdAt: NOW + 1,
      source: { kind: 'text', text: 'one' },
    });
    expect((await rows.findPending({ threadID: THREAD, no: no(2) }, NOW))._unsafeUnwrap()?.source).toEqual({ kind: 'text', text: 'a summary' });
    expect((await rows.findPending({ threadID: THREAD, no: no(3) }, NOW))._unsafeUnwrap()?.source).toEqual({ kind: 'r2', key: 'bodies/long' });
    expect((await rows.findPending({ threadID: THREAD, no: no(4) }, NOW))._unsafeUnwrap()).toBeUndefined();
  });

  it.each(STATES)('lists a post that is $kind for exactly the work fx names', async (state) => {
    await write('x');
    await put(state);
    const rows = createEmbeddingRepository(db);

    const embed = (await rows.listPending(NOW, 10))._unsafeUnwrap().map(({ embedding }) => ({ embedding, work: 'embed' }));
    const remove = (await rows.listRemoving(NOW, 10))._unsafeUnwrap().map(({ embedding }) => ({ embedding, work: 'removeVectors' }));

    expect([...embed, ...remove]).toEqual(fx(state).map((effect) => ({ embedding: state, work: effect.kind })));
  });

  it('lists due posts with the fewest failures first, then the newest', async () => {
    for (const text of ['1', '2', '3', '4', '5']) await write(text);
    await env.DB.batch([
      env.DB.prepare('UPDATE posts SET embed_attempts = 1 WHERE no = 5'),
      env.DB.prepare(`UPDATE posts SET embed_state = 'embedded' WHERE no = 4`),
      env.DB.prepare('UPDATE posts SET embed_after = 101 WHERE no = 3'),
      env.DB.prepare('UPDATE posts SET embed_after = 100 WHERE no = 1'),
    ]);
    const rows = createEmbeddingRepository(db);
    const nos = async (now: number, limit: number) => (await rows.listPending(now, limit))._unsafeUnwrap().map((row) => Number(row.no));

    expect(await nos(100, 10)).toEqual([2, 1, 5]);
    expect(await nos(100, 2)).toEqual([2, 1]);
    expect(await nos(101, 10)).toEqual([3, 2, 1, 5]);
  });

  it('lists due deleted posts', async () => {
    for (const text of ['1', '2', '3']) await write(text);
    await env.DB.batch([
      env.DB.prepare(`UPDATE posts SET embed_state = 'removing', embed_after = 100 WHERE no = 1`),
      env.DB.prepare(`UPDATE posts SET embed_state = 'removing', embed_after = 101 WHERE no = 2`),
    ]);

    expect((await createEmbeddingRepository(db).listRemoving(100, 10))._unsafeUnwrap()).toEqual([{ threadID: THREAD, no: 1, embedding: { kind: 'removing' }, after: 100 }]);
  });

  it('marks only the rows that are still as they were read', async () => {
    for (const text of ['1', '2', '3', '4']) await write(text);
    const rows = createEmbeddingRepository(db);
    const read = (await rows.listPending(NOW, 10))._unsafeUnwrap();
    await env.DB.batch([
      env.DB.prepare('UPDATE posts SET embed_after = 1 WHERE no = 1'),
      env.DB.prepare('UPDATE posts SET embed_attempts = 1 WHERE no = 2'),
      env.DB.prepare(`UPDATE posts SET embed_state = 'abandoned' WHERE no = 3`),
    ]);

    (await rows.mark(read.map((row) => ({ row, next: { kind: 'pending', attempts: 4 }, after: 77 }))))._unsafeUnwrap();
    (await rows.mark([]))._unsafeUnwrap();

    expect(await Promise.all([1, 2, 3, 4].map(async (n) => columnsOf(n)))).toEqual([
      { embed_state: 'pending', embed_attempts: 0, embed_after: 1 },
      { embed_state: 'pending', embed_attempts: 1, embed_after: 0 },
      { embed_state: 'abandoned', embed_attempts: 0, embed_after: 0 },
      { embed_state: 'pending', embed_attempts: 4, embed_after: 77 },
    ]);
  });

  it.each([
    ['listPending', LIST_PENDING_SQL, 'posts_embed_pending_idx', [NOW, 100]],
    ['listRemoving', LIST_REMOVING_SQL, 'posts_embed_removing_idx', [NOW, 100]],
    ['mark', MARK_SQL, 'SEARCH posts USING INDEX', ['[]']],
  ] as const)('%s never scans posts', async (_name, sql, uses, binds) => {
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...binds)
      .all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail).join('\n');

    expect(plan).toContain(uses);
    expect(plan).not.toMatch(/SCAN (p|posts)(?! USING INDEX posts_embed_)/);
    expect(plan).not.toContain('TEMP B-TREE');
  });
});

describe('semantic search on D1', () => {
  const POSTS = {
    glitch: 'グリッチとデータモッシュの作り方',
    proposal: '却下された案をいつ再提案してよいか',
    quiet: '静音時間は23時から7時まで。読み上げは止める',
    other: '今日の昼ごはんはカレー',
  } as const;
  const PARAPHRASES = [
    ['映像が壊れていく表現', POSTS.glitch],
    ['断られた提案をもう一度出す条件', POSTS.proposal],
    ['夜中に声を出してはいけない時間帯', POSTS.quiet],
  ] as const;

  const bodies: BodyStore = { put: () => okAsync(undefined), get: () => errAsync(new StorageUnavailableError()), delete: () => okAsync(undefined) } as unknown as BodyStore;

  const wired = (index: SemanticIndex) => ({
    embedding: createEmbeddingService({ index, rows: createEmbeddingRepository(db), bodies }),
    find: async (input: Pick<SearchInput, 'query'> & Partial<SearchInput>) => {
      const search = createSearchService({ boards: createBoardRepository(db), search: createSearchRepository(db), index, now: () => NOW });
      return (await search.search({ sort: 'relevance', ...input }))._unsafeUnwrap();
    },
  });
  const excerpts = (page: { readonly hits: readonly { readonly excerpt: string }[] }) => page.hits.map(({ excerpt }) => excerpt);

  it.each(PARAPHRASES)('finds 「%s」 by meaning, where keyword finds nothing', async (query, wanted) => {
    for (const text of Object.values(POSTS)) await write(text);
    const { embedding, find } = wired(fakeSemanticIndex().index);
    (await embedding.embedPending(NOW))._unsafeUnwrap();

    expect(excerpts(await find({ query }))).toEqual([]);
    expect(excerpts(await find({ query, mode: 'semantic' }))[0]).toBe(wanted);
    expect(excerpts(await find({ query, mode: 'hybrid' }))[0]).toBe(wanted);
  });

  it('hybrid also finds a post that is not embedded yet, by its words', async () => {
    await write(POSTS.quiet);
    const { embedding, find } = wired(fakeSemanticIndex().index);
    (await embedding.embedPending(NOW))._unsafeUnwrap();
    await write('カレーの店');

    expect(excerpts(await find({ query: 'カレー', mode: 'semantic' }))).toEqual([POSTS.quiet]);
    expect(excerpts(await find({ query: 'カレー', mode: 'hybrid' })).toSorted()).toEqual(['カレーの店', POSTS.quiet].toSorted());
  });

  it('applies every filter in D1, whatever the index let through', async () => {
    await seedAttachment('01JFZ8Y3X5K7M9N0P1Q2R3S4A1');
    await write('夜中 1', { now: NOW + 1 });
    await write('夜中 2 https://example.com/x', { now: NOW + 2, author: { name: 'bob', trip: TRIP } });
    await write('夜中 3', { now: NOW + 3, attachmentIDs: ['01JFZ8Y3X5K7M9N0P1Q2R3S4A1'] as unknown as NewPost['attachmentIDs'] }, OTHER_THREAD);
    const { index } = fakeSemanticIndex();
    // An index that narrows by nothing: what is stale or not indexed there must still be right.
    const { embedding, find } = wired({ ...index, nearest: (values) => index.nearest(values, {}) });
    (await embedding.embedPending(NOW))._unsafeUnwrap();
    const nos = async (filter: Partial<SearchInput>) => excerpts(await find({ query: '静音時間', mode: 'semantic', sort: 'old', ...filter })).map((text) => Number(text[3]));

    expect(await nos({})).toEqual([1, 2, 3]);
    expect(await nos({ board: 'misc' as SearchInput['board'] })).toEqual([3]);
    expect(await nos({ threadID: THREAD })).toEqual([1, 2]);
    expect(await nos({ trip: TRIP })).toEqual([2]);
    expect(await nos({ authorName: 'bob' })).toEqual([2]);
    expect(await nos({ from: NOW + 2 })).toEqual([2, 3]);
    expect(await nos({ to: NOW + 2 })).toEqual([1]);
    expect(await nos({ hasAttachment: true })).toEqual([3]);
    expect(await nos({ url: { kind: 'any' } })).toEqual([2]);
    expect(await nos({ url: { kind: 'domain', domain: 'example.com' } })).toEqual([2]);
    expect(await nos({ url: { kind: 'domain', domain: 'example.org' } })).toEqual([]);
  });

  it('answers a moved thread by its board in D1 while its vectors still name the old one', async () => {
    await write(POSTS.quiet);
    const { index, stored } = fakeSemanticIndex();
    const { embedding, find } = wired(index);
    (await embedding.embedPending(NOW))._unsafeUnwrap();

    await env.DB.prepare(`UPDATE threads SET board_slug = 'misc' WHERE id = ?`).bind(THREAD).run();

    expect(excerpts(await find({ query: '夜中', mode: 'semantic', board: SLUG }))).toEqual([]);
    expect((await find({ query: '夜中', mode: 'semantic' })).hits[0]?.board).toBe('misc');
    // The cron after the grace brings the vectors up to date.
    (await embedding.embedPending(FAR))._unsafeUnwrap();
    expect(stored().map(({ metadata }) => metadata.board)).toEqual(['misc']);
    expect(excerpts(await find({ query: '夜中', mode: 'semantic', board: 'misc' as SearchInput['board'] }))).toEqual([POSTS.quiet]);
  });

  it('never leaves a post embedded with the board its thread left, when the write and a cron run embed it at once', async () => {
    await write(POSTS.quiet);
    const { index, stored } = fakeSemanticIndex();
    const cronReads = latch();
    const cronGoesOn = latch();
    const held: SemanticIndex = {
      ...index,
      embed: (texts) => {
        cronReads.resolve();
        return ResultAsync.fromSafePromise(cronGoesOn.promise).andThen(() => index.embed(texts));
      },
    };
    const cron = wired(held).embedding.embedPending(NOW);
    await cronReads.promise;
    await env.DB.prepare(`UPDATE threads SET board_slug = 'misc' WHERE id = ?`).bind(THREAD).run();
    (await wired(index).embedding.embedPost({ threadID: THREAD, no: no(1) }, Date.now()))._unsafeUnwrap();
    cronGoesOn.resolve();
    (await cron)._unsafeUnwrap();

    expect((await columnsOf(1)).embed_state).toBe('pending');
    (await wired(index).embedding.embedPending(FAR))._unsafeUnwrap();
    expect((await columnsOf(1)).embed_state).toBe('embedded');
    expect(stored().map(({ metadata }) => metadata.board)).toEqual(['misc']);
  });

  it('never shows a deleted post, before or after its vectors are gone', async () => {
    await write(POSTS.quiet);
    const { index, stored } = fakeSemanticIndex();
    const { embedding, find } = wired(index);
    (await embedding.embedPending(NOW))._unsafeUnwrap();
    await env.DB.prepare('UPDATE posts SET deleted_at = 1').run();

    expect(stored()).toHaveLength(1);
    expect(excerpts(await find({ query: '夜中', mode: 'semantic' }))).toEqual([]);
    expect(excerpts(await find({ query: '夜中', mode: 'hybrid' }))).toEqual([]);

    (await embedding.removeDeleted(NOW))._unsafeUnwrap();
    expect(stored()).toHaveLength(1);
    (await embedding.removeDeleted(FAR))._unsafeUnwrap();
    expect(stored()).toEqual([]);
    expect((await columnsOf(1)).embed_state).toBe('removed');
  });
});
