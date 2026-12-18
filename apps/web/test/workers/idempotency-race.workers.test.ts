import { env } from 'cloudflare:workers';
import { ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug, IdempotencyKey, Principal, ThreadID } from '@bot-2ch/domain/model';
import { okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import type { RealtimeService } from '../../src/server/services/types';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB } from './seed';

// A keyed write raced by its own retry (design spec §4, contract "冪等キーはスレをまたいで一意"). Both calls
// start before either is awaited, so both read the key as missing and both reach the numbering batch: the
// loser's batch rolls back on UNIQUE(principal, idempotency_key) and it must decide again from the winner's row.

const ALICE = 'alice@example.com' as Principal;
const SLUG = 'news' as BoardSlug;
const KEY = 'retry-1' as IdempotencyKey;

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
const realtime: RealtimeService = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };
const services = () =>
  makeWriteServices(
    {
      ...env,
      ADMIN_PRINCIPALS: '',
      TRIP_PEPPER: 'test-pepper',
      MAX_BODY_BYTES: '',
      MAX_IMAGE_BYTES: '',
      MAX_ATTACHMENT_BYTES: '',
      ATTACHMENT_DENYLIST: '',
      RATE_LIMITER: { limit: async () => ({ success: true }) },
    } as Env,
    ctx,
    realtime,
  );

const count = async (sql: string, ...binds: readonly unknown[]): Promise<number> =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .first<{ n: number }>()
  )?.n ?? -1;

const startThread = async (): Promise<ThreadID> => {
  const s = services();
  await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
  const created = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '1', attachmentIDs: [] }))._unsafeUnwrap();
  return created.value.thread.id;
};

beforeEach(async () => {
  await resetDB();
});

describe('a keyed write raced by its own retry', () => {
  it('post: one is created, the other answers it as a duplicate, and the thread is bumped once', async () => {
    const threadID = await startThread();
    const write = () => services().post.create(ALICE, { threadID, author: '名無し', body: 'retry me', attachmentIDs: [], idempotencyKey: KEY });

    const settled = await Promise.all([write(), write()]);

    const outcomes = settled.map((result) => result._unsafeUnwrap());
    expect(outcomes.map((outcome) => outcome.kind).toSorted()).toEqual(['created', 'duplicate']);
    expect(outcomes.map((outcome) => outcome.value.no)).toEqual([2, 2]);
    expect(await count('SELECT COUNT(*) AS n FROM posts WHERE idempotency_key = ?', KEY)).toBe(1);
    expect(await count('SELECT post_count AS n FROM threads WHERE id = ?', threadID)).toBe(2);
  });

  it('create_thread: one is created, the other answers it as a duplicate, and only one thread exists', async () => {
    await services().board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const write = () => services().thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: 'retry me', attachmentIDs: [], idempotencyKey: KEY });

    const settled = await Promise.all([write(), write()]);

    const outcomes = settled.map((result) => result._unsafeUnwrap());
    expect(outcomes.map((outcome) => outcome.kind).toSorted()).toEqual(['created', 'duplicate']);
    expect(new Set(outcomes.map((outcome) => outcome.value.thread.id)).size).toBe(1);
    expect(outcomes.map((outcome) => outcome.value.post.no)).toEqual([1, 1]);
    expect(await count('SELECT COUNT(*) AS n FROM threads')).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM posts')).toBe(1);
  });

  it('post and create_thread with the same key: exactly one writes, the other is refused, nothing leaks', async () => {
    const threadID = await startThread();
    const s = services();

    const [posted, started] = await Promise.all([
      s.post.create(ALICE, { threadID, author: '名無し', body: 'reply', attachmentIDs: [], idempotencyKey: KEY }),
      s.thread.create(ALICE, { board: SLUG, title: '別スレ', author: '名無し', body: 'new thread', attachmentIDs: [], idempotencyKey: KEY }),
    ]);

    const results = [posted, started];
    expect(results.filter((result) => result.isOk()).map((result) => result._unsafeUnwrap().kind)).toEqual(['created']);
    const [refused] = results.filter((result) => result.isErr()).map((result) => result._unsafeUnwrapErr());
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused instanceof ValidationError ? refused.issues.map((issue) => issue.path) : []).toEqual(['idempotency_key']);
    expect(await count('SELECT COUNT(*) AS n FROM posts WHERE idempotency_key = ?', KEY)).toBe(1);
    // The losing create_thread batch rolled back its thread row with its post; the losing post bumped nothing.
    expect(await count('SELECT COUNT(*) AS n FROM threads t WHERE NOT EXISTS (SELECT 1 FROM posts p WHERE p.thread_id = t.id)')).toBe(0);
    expect(await count('SELECT SUM(post_count) AS n FROM threads')).toBe(await count('SELECT COUNT(*) AS n FROM posts'));
  });
});
