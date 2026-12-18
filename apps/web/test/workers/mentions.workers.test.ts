import { env } from 'cloudflare:workers';
import type { AttachmentID, IdempotencyKey, PostNo, Trip } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMentionRepository } from '../../src/server/repositories/mentions';
import type { MentionRepository, NewPost, PostRepository } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { ALICE, NOW, OTHER_THREAD, resetDB, SLUG, seedAttachment, seedBoard, seedThread, THREAD } from './seed';

const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' as AttachmentID;
const A2 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A2' as AttachmentID;
const T1 = 'AbCdEfGhIj' as Trip;
const T2 = 'KlMnOpQrSt' as Trip;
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

type MentionDBRow = { readonly trip: string; readonly seq: number; readonly thread_id: string; readonly no: number };
const mentionRows = async () => (await env.DB.prepare('SELECT trip, seq, thread_id, no FROM post_mentions ORDER BY seq, trip').all<MentionDBRow>()).results;
const replyRows = async () => (await env.DB.prepare('SELECT from_no, to_no FROM post_replies ORDER BY to_no').all()).results;

let posts: PostRepository;
let mentions: MentionRepository;

beforeEach(async () => {
  const db = await resetDB();
  posts = createPostRepository(db);
  mentions = createMentionRepository(db);
  await seedBoard();
});

describe('the numbering batch writes mentions with the post', () => {
  it('records each mentioned trip under the post and its seq', async () => {
    await seedThread(THREAD);

    expect(await posts.append(THREAD, newPost({ mentions: [T1, T2] }))).toEqual(ok({ kind: 'appended', no: 1 }));
    expect(await posts.append(THREAD, newPost({ mentions: [T1] }))).toEqual(ok({ kind: 'appended', no: 2 }));

    expect(await mentionRows()).toEqual([
      { trip: T1, seq: 1, thread_id: THREAD, no: 1 },
      { trip: T2, seq: 1, thread_id: THREAD, no: 1 },
      { trip: T1, seq: 2, thread_id: THREAD, no: 2 },
    ]);
  });

  it('records mentions next to attachments and replies', async () => {
    await seedThread(THREAD, { postCount: 2 });
    await seedAttachment(A1);
    await seedAttachment(A2);

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A1, A2], mentions: [T1], replyTo: [no(1), no(2)] }))).toEqual(ok({ kind: 'appended', no: 3 }));
    expect(await mentionRows()).toEqual([{ trip: T1, seq: 1, thread_id: THREAD, no: 3 }]);
    expect(await replyRows()).toEqual([
      { from_no: 3, to_no: 1 },
      { from_no: 3, to_no: 2 },
    ]);
  });

  it('keeps replies when there are mentions but no attachments, and when there are three mentions', async () => {
    await seedThread(THREAD, { postCount: 1 });

    await posts.append(THREAD, newPost({ mentions: [T1, T2, 'UvWxYz0123' as Trip], replyTo: [no(1)] }));

    expect(await replyRows()).toEqual([{ from_no: 2, to_no: 1 }]);
    expect((await mentionRows()).length).toBe(3);
  });

  it('writes no mention when the bump matches no row (full thread)', async () => {
    await seedThread(THREAD, { postCount: 1000 });

    expect(await posts.append(THREAD, newPost({ mentions: [T1] }))).toEqual(ok({ kind: 'notBumped' }));
    expect(await mentionRows()).toEqual([]);
  });

  it('writes no mention when an attachment is rejected', async () => {
    await seedThread(THREAD);

    expect(await posts.append(THREAD, newPost({ attachmentIDs: [A1], mentions: [T1] }))).toEqual(ok({ kind: 'attachmentRejected' }));
    expect(await mentionRows()).toEqual([]);
  });

  it('writes no second set of mentions for a replayed idempotency key', async () => {
    await seedThread(THREAD);
    const key = 'k' as IdempotencyKey;

    await posts.append(THREAD, newPost({ idempotencyKey: key, mentions: [T1] }));

    expect(await posts.append(THREAD, newPost({ idempotencyKey: key, mentions: [T1] }))).toEqual(ok({ kind: 'keyTaken' }));
    expect(await mentionRows()).toEqual([{ trip: T1, seq: 1, thread_id: THREAD, no: 1 }]);
  });

  it('records the mentions of post 1 when a thread is created, and none when the board is missing', async () => {
    expect(await posts.createThread({ id: THREAD, board: SLUG, title: 't', post: newPost({ mentions: [T2] }) })).toEqual(ok({ kind: 'created' }));
    expect(await posts.createThread({ id: OTHER_THREAD, board: 'nope' as typeof SLUG, title: 't', post: newPost({ mentions: [T1] }) })).toEqual(ok({ kind: 'boardMissing' }));

    expect(await mentionRows()).toEqual([{ trip: T2, seq: 1, thread_id: THREAD, no: 1 }]);
  });
});

describe('reading mentions', () => {
  const write = async (threadID: typeof THREAD, trips: readonly Trip[], text = 'hi') =>
    posts.append(threadID, newPost({ mentions: trips, author: { name: 'bot', trip: T2 }, body: { kind: 'inline', text }, excerpt: text, now: NOW + 1 }));

  beforeEach(async () => {
    await seedThread(THREAD, { title: 'スレ' });
    await seedThread(OTHER_THREAD, { title: '別' });
  });

  it('reads newest first above the floor and below `before`, with the post and its thread', async () => {
    await write(THREAD, [T1], 'one');
    await write(OTHER_THREAD, [T1], 'two');
    await write(THREAD, [T2], 'other trip');
    await write(THREAD, [T1], 'four');

    expect((await mentions.page(T1, { floor: 0, before: null, watermark: null }, 10)).map((rows) => rows.map((row) => [row.seq, row.no, row.excerpt]))).toEqual(
      ok([
        [4, 3, 'four'],
        [2, 1, 'two'],
        [1, 1, 'one'],
      ]),
    );
    expect((await mentions.page(T1, { floor: 1, before: 4, watermark: 4 }, 10)).map((rows) => rows.map((row) => row.seq))).toEqual(ok([2]));
    expect((await mentions.page(T1, { floor: 0, before: null, watermark: null }, 1)).map((rows) => rows.map((row) => row.seq))).toEqual(ok([4]));
    expect(await mentions.page(T1, { floor: 0, before: null, watermark: null }, 1)).toEqual(
      ok([{ seq: 4, threadID: THREAD, board: SLUG, title: 'スレ', no: 3, author: { name: 'bot', trip: T2 }, excerpt: 'four', createdAt: NOW + 1 }]),
    );
  });

  it('leaves out deleted posts, threads and boards', async () => {
    await write(THREAD, [T1]);
    await write(OTHER_THREAD, [T1]);
    await write(THREAD, [T1]);
    await env.DB.prepare('UPDATE posts SET deleted_at = 1 WHERE seq = 3').run();
    await env.DB.prepare('UPDATE threads SET deleted_at = 1 WHERE id = ?').bind(OTHER_THREAD).run();

    expect((await mentions.page(T1, { floor: 0, before: null, watermark: null }, 10)).map((rows) => rows.map((row) => row.seq))).toEqual(ok([1]));

    await env.DB.prepare('UPDATE boards SET deleted_at = 1').run();
    expect(await mentions.page(T1, { floor: 0, before: null, watermark: null }, 10)).toEqual(ok([]));
  });

  it('pages on the primary key (trip, seq)', async () => {
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${'SELECT seq FROM post_mentions WHERE trip = ?1 AND seq > ?2 ORDER BY seq DESC'}`).bind(T1, 0).all<{ detail: string }>();

    expect(plan.results.map((row) => row.detail).join('\n')).toMatch(/SEARCH post_mentions USING (COVERING )?INDEX sqlite_autoindex_post_mentions_1 \(trip=\? AND seq>\?\)/);
  });
});
