import { env } from 'cloudflare:workers';
import { PostNotFoundError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import type { AttachmentID, IdempotencyKey, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { err, ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewPost, PostRepository, ThreadRepository } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createThreadRepository } from '../../src/server/repositories/threads';
import { ALICE, BOB, NOW, OTHER_THREAD, resetDB, SLUG, seedAttachment, seedBoard, seedThread, THREAD } from './seed';

const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' as AttachmentID;
const A2 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A2' as AttachmentID;
const A3 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A3' as AttachmentID;
const A4 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A4' as AttachmentID;
const no = (n: number) => n as PostNo;

const newPost = (fields: Partial<NewPost> = {}): NewPost => ({
  principal: ALICE,
  author: { name: '名無し', trip: null },
  body: { kind: 'inline', text: 'hello' },
  bodyChars: 5,
  excerpt: 'hello',
  replyTo: [],
  mentions: [],
  attachmentIDs: [],
  now: NOW,
  ...fields,
});

const postCount = async (threadID = THREAD) => (await env.DB.prepare('SELECT post_count FROM threads WHERE id = ?').bind(threadID).first<{ post_count: number }>())?.post_count;
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const attachedAt = async (id: string) => (await env.DB.prepare('SELECT attached_at FROM attachments WHERE id = ?').bind(id).first<{ attached_at: number | null }>())?.attached_at;

let posts: PostRepository;
let threads: ThreadRepository;

beforeEach(async () => {
  const db = await resetDB();
  posts = createPostRepository(db);
  threads = createThreadRepository(db);
  await seedBoard();
});

describe('append (numbering batch)', () => {
  it('numbers posts and finds them by idempotency key', async () => {
    await seedThread(THREAD);

    expect(await posts.append(THREAD, newPost())).toEqual(ok({ kind: 'appended', no: 1 }));
    expect(await posts.append(THREAD, newPost({ idempotencyKey: 'k' as IdempotencyKey }))).toEqual(ok({ kind: 'appended', no: 2 }));
    expect(await posts.findByKey(ALICE, 'k' as IdempotencyKey)).toEqual(ok({ kind: 'hit', post: { threadID: THREAD, no: 2 } }));
    expect(await posts.findByKey(BOB, 'k' as IdempotencyKey)).toEqual(ok({ kind: 'miss' }));
  });

  it('bumps last_posted_at', async () => {
    await seedThread(THREAD, { lastPostedAt: 1 });
    await posts.append(THREAD, newPost({ now: NOW + 5 }));

    expect((await threads.require(THREAD)).map((record) => record.thread.lastPostedAt)).toEqual(ok(NOW + 5));
  });

  it.each([
    ['full', { postCount: 1000 }],
    ['archived', { archived: true }],
    ['deleted', { deletedAt: 5 }],
  ] as const)('writes nothing to a %s thread, attachments included', async (_name, fields) => {
    await seedThread(THREAD, fields);
    await seedAttachment(A1);

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A1], replyTo: [no(1)] }))).toEqual(ok({ kind: 'notBumped' }));
    expect(await count('posts')).toBe(0);
    expect(await count('post_attachments')).toBe(0);
    expect(await count('post_replies')).toBe(0);
    expect(await attachedAt(A1)).toBeNull();
  });

  it('writes nothing to a missing thread', async () => {
    expect(await posts.append(THREAD, newPost())).toEqual(ok({ kind: 'notBumped' }));
  });

  it('reports a taken key and rolls the bump back', async () => {
    await seedThread(THREAD);
    await posts.append(THREAD, newPost({ idempotencyKey: 'k' as IdempotencyKey }));

    expect(await posts.append(THREAD, newPost({ idempotencyKey: 'k' as IdempotencyKey }))).toEqual(ok({ kind: 'keyTaken' }));
    expect(await postCount()).toBe(1);
  });

  it('attaches four uploads in order and stamps them', async () => {
    await seedThread(THREAD);
    for (const id of [A1, A2, A3, A4]) await seedAttachment(id, { kind: id === A2 ? 'image' : 'file' });

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A3, A1, A4, A2], now: NOW + 9 }))).toEqual(ok({ kind: 'appended', no: 1 }));
    const record = await posts.require(THREAD, no(1));
    expect(record.map((value) => (value.state.kind === 'visible' ? value.state.attachments.map((attachment) => attachment.id) : []))).toEqual(ok([A3, A1, A4, A2]));
    expect(await attachedAt(A2)).toBe(NOW + 9);
  });

  it.each([
    ['expired', { createdAt: NOW - ATTACHMENT_TTL_MS }],
    ['owned by someone else', { by: BOB }],
    ['already attached', { attachedAt: 3 }],
    ['swept', { sweptAt: 3 }],
    ['deleted', { deletedAt: 3 }],
  ] as const)('rolls the whole write back when one of four uploads is %s', async (_name, fields) => {
    await seedThread(THREAD);
    for (const id of [A1, A2, A3]) await seedAttachment(id);
    await seedAttachment(A4, fields);

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A1, A2, A3, A4], replyTo: [no(1)] }))).toEqual(ok({ kind: 'attachmentRejected' }));
    expect(await postCount()).toBe(0);
    expect(await count('posts')).toBe(0);
    expect(await count('post_attachments')).toBe(0);
    expect(await attachedAt(A1)).toBeNull();
  });

  it('rejects an upload id that does not exist', async () => {
    await seedThread(THREAD);

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A1] }))).toEqual(ok({ kind: 'attachmentRejected' }));
  });

  it('rejects an upload attached to another post since the read (UNIQUE attachment_id)', async () => {
    await seedThread(THREAD);
    await seedAttachment(A1);
    await posts.append(THREAD, newPost({ attachmentIDs: [A1] }));
    await env.DB.prepare('UPDATE attachments SET attached_at = NULL').run();

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A1] }))).toEqual(ok({ kind: 'attachmentRejected' }));
    expect(await postCount()).toBe(1);
  });

  it('keeps >>N replies only to earlier posts', async () => {
    await seedThread(THREAD, { postCount: 2 });

    await posts.append(THREAD, newPost({ replyTo: [no(1), no(2), no(3), no(9)] }));

    const replies = (await env.DB.prepare('SELECT from_no, to_no FROM post_replies ORDER BY to_no').all()).results;
    expect(replies).toEqual([
      { from_no: 3, to_no: 1 },
      { from_no: 3, to_no: 2 },
    ]);
  });

  it('stores replies after attachments in the same batch', async () => {
    await seedThread(THREAD, { postCount: 1 });
    await seedAttachment(A1);
    await seedAttachment(A2);

    await posts.append(THREAD, newPost({ attachmentIDs: [A1, A2], replyTo: [no(1)] }));

    expect((await posts.require(THREAD, no(2))).map((record) => (record.state.kind === 'visible' ? record.state.replyTo : []))).toEqual(ok([1]));
  });

  it('stores an R2 body key instead of the text', async () => {
    await seedThread(THREAD);
    await posts.append(THREAD, newPost({ body: { kind: 'r2', key: 'bodies/x' }, bodyChars: 70_000, excerpt: 'head' }));

    expect((await posts.require(THREAD, no(1))).map((record) => (record.state.kind === 'visible' ? record.state.body : undefined))).toEqual(ok({ kind: 'r2', key: 'bodies/x' }));
  });
});

describe('createThread', () => {
  const thread = (fields: Partial<NewPost> = {}) => ({ id: THREAD, board: SLUG, title: 'スレ', post: newPost(fields) });

  it('creates the thread with post 1, indexed under its board', async () => {
    expect(await posts.createThread(thread({ body: { kind: 'inline', text: '今日の雑談スレです' } }))).toEqual(ok({ kind: 'created' }));
    expect((await threads.require(THREAD)).map((record) => [record.thread.postCount, record.thread.title, record.purge])).toEqual(ok([1, 'スレ', 'requested']));
    const hits = (await env.DB.prepare('SELECT board_slug FROM posts_fts WHERE posts_fts MATCH ?').bind('雑談ス').all()).results;
    expect(hits).toEqual([{ board_slug: SLUG }]);
  });

  it('refuses a deleted or missing board', async () => {
    await seedBoard('gone', { deletedAt: 1 });

    expect(await posts.createThread({ ...thread(), board: 'gone' as typeof SLUG })).toEqual(ok({ kind: 'boardMissing' }));
    expect(await posts.createThread({ ...thread(), board: 'nope' as typeof SLUG })).toEqual(ok({ kind: 'boardMissing' }));
    expect(await count('threads')).toBe(0);
  });

  it('reports a taken key and writes no thread', async () => {
    await posts.createThread(thread({ idempotencyKey: 'k' as IdempotencyKey }));

    expect(await posts.createThread({ ...thread({ idempotencyKey: 'k' as IdempotencyKey }), id: OTHER_THREAD })).toEqual(ok({ kind: 'keyTaken' }));
    expect(await count('threads')).toBe(1);
  });

  it('attaches uploads to post 1 or rolls back', async () => {
    await seedAttachment(A1);
    await seedAttachment(A2, { by: BOB });

    expect(await posts.createThread(thread({ attachmentIDs: [A1, A2] }))).toEqual(ok({ kind: 'attachmentRejected' }));
    expect(await count('threads')).toBe(0);
    expect(await posts.createThread(thread({ attachmentIDs: [A1] }))).toEqual(ok({ kind: 'created' }));
    expect(await attachedAt(A1)).toBe(NOW);
  });
});

describe('reading posts', () => {
  beforeEach(async () => {
    await seedThread(THREAD);
    for (const body of ['one', 'two', 'three', 'four']) await posts.append(THREAD, newPost({ body: { kind: 'inline', text: body } }));
    await env.DB.prepare("UPDATE posts SET deleted_at = 7, deleted_reason = 'spam' WHERE no = 2").run();
  });

  it('reads a range from the low end or the high end, ascending', async () => {
    const nos = async (from: number, to: number, limit: number, fromEnd: boolean, order: 'asc' | 'desc' = 'asc') =>
      (await posts.range(THREAD, { from, to, limit, fromEnd, order })).map((records) => records.map((record) => record.no));

    expect(await nos(1, 4, 2, false)).toEqual(ok([1, 2]));
    expect(await nos(1, 4, 2, true)).toEqual(ok([3, 4]));
    expect(await nos(5, 9, 2, false)).toEqual(ok([]));
    expect(await nos(1, 4, 2, true, 'desc')).toEqual(ok([4, 3]));
    expect(await nos(1, 4, 3, false, 'desc')).toEqual(ok([3, 2, 1]));
  });

  it('reads a deleted post without its body', async () => {
    expect(await posts.require(THREAD, no(2))).toEqual(ok({ threadID: THREAD, no: 2, createdAt: NOW, state: { kind: 'deleted', deletedAt: 7, reason: 'spam' } }));
  });

  it('reads a visible post with its inline body', async () => {
    expect((await posts.require(THREAD, no(3))).map((record) => record.state)).toEqual(
      ok({ kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'inline', text: 'three' }, bodyChars: 5, excerpt: 'hello', attachments: [], replyTo: [] }),
    );
  });

  it('reports a missing post', async () => {
    expect(await posts.require(THREAD, no(9))).toEqual(err(new PostNotFoundError(THREAD, no(9))));
  });
});

describe('thread repository', () => {
  it('lists live threads of a live board by bump or by creation', async () => {
    await seedThread(THREAD, { createdAt: 1, lastPostedAt: 9 });
    await seedThread(OTHER_THREAD, { createdAt: 2, lastPostedAt: 3 });
    await seedThread('01JFZ8Y3X5K7M9N0P1Q2R3S4TC', { createdAt: 5, deletedAt: 6 });

    const ids = async (sort: 'bump' | 'new', after?: { at: number; id: string }) =>
      (await threads.list(SLUG, { order: { sort, direction: 'desc' }, ...(after === undefined ? {} : { after }), limit: 10 })).map((rows) => rows.map((row) => row.id));

    expect(await ids('bump')).toEqual(ok([THREAD, OTHER_THREAD]));
    expect(await ids('new')).toEqual(ok([OTHER_THREAD, THREAD]));
    expect(await ids('bump', { at: 9, id: THREAD })).toEqual(ok([OTHER_THREAD]));
    expect(await ids('new', { at: 2, id: OTHER_THREAD })).toEqual(ok([THREAD]));
  });

  it('lists nothing on a deleted board', async () => {
    await seedBoard('gone', { deletedAt: 1 });
    await seedThread(THREAD, { board: 'gone' });

    expect(await threads.list('gone' as typeof SLUG, { order: { sort: 'bump', direction: 'desc' }, limit: 10 })).toEqual(ok([]));
  });

  it.each([
    [{}, { kind: 'open' }],
    [{ postCount: 1000 }, { kind: 'full' }],
    [{ postCount: 1000, archived: true }, { kind: 'archived' }],
    [
      { archived: true, deletedAt: 4 },
      { kind: 'deleted', deletedAt: 4 },
    ],
  ] as const)('maps %j to state %j', async (fields, state) => {
    await seedThread(THREAD, fields);

    expect((await threads.require(THREAD)).map((record) => record.thread.state)).toEqual(ok(state));
  });

  it('reads the purge mark', async () => {
    await seedThread(THREAD, { deletedAt: 4, purgedAt: 5 });

    expect((await threads.require(THREAD)).map((record) => record.purge)).toEqual(ok('done'));
  });

  it('reports a missing thread', async () => {
    expect(await threads.require('01JFZ8Y3X5K7M9N0P1Q2R3S4ZZ' as ThreadID)).toEqual(err(new ThreadNotFoundError('01JFZ8Y3X5K7M9N0P1Q2R3S4ZZ' as ThreadID)));
  });
});
