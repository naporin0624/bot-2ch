import type { BoardSlug, IdempotencyKey, PostNo, Principal, ThreadID } from '@bot-2ch/domain/model';
import { env } from 'cloudflare:workers';
import { errAsync, okAsync } from 'neverthrow';
import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { createHostDispatch } from '../../src/server/dispatch-host';
import type { MakeServices, RealtimeService, RealtimeSignal, Services } from '../../src/server/services/types';
import { createShareApp } from '../../src/server/share-app';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB, seedAttachment } from './seed';

// create_thread with branch_from end to end on local D1 (specs/thread-branch.qnt).

const ALICE = 'alice@example.com' as Principal;
const NEWS = 'news' as BoardSlug;
const DEV = 'dev' as BoardSlug;
const SHARE_HOST = 'share.example.test';
const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1';
const one = 1 as PostNo;

const deferred: Promise<unknown>[] = [];
const signals: RealtimeSignal[] = [];
const ctx = { waitUntil: (work: Promise<unknown>) => void deferred.push(work), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
const realtime: RealtimeService = {
  notify: (signal) => {
    signals.push(signal);
    return okAsync(undefined);
  },
  connect: () => okAsync(new Response(null)),
};
const testEnv = {
  ...env,
  ENVIRONMENT: 'production',
  SHARE_HOST,
  TRIP_PEPPER: 'test-pepper',
  ADMIN_PRINCIPALS: ALICE,
  MAX_BODY_BYTES: '',
  MAX_IMAGE_BYTES: '',
  MAX_ATTACHMENT_BYTES: '',
  ATTACHMENT_DENYLIST: '',
  RATE_LIMITER: { limit: async () => ({ success: true }) },
  SHARE_RATE_LIMITER: { limit: async () => ({ success: true }) },
} as Env;
const makeServices: MakeServices = (bindings, executionCtx) => ({ ...makeWriteServices(bindings, executionCtx, realtime), realtime });
const renderPage = () => new Response('page');
const fetch = createHostDispatch({
  app: createApp(makeServices, { verifyAccessToken: () => errAsync(new UnauthorizedError()), print: () => undefined, renderPage }),
  shareApp: createShareApp(makeServices, { print: () => undefined, renderPage }),
});

let s: Services;

const create = (title: string, fields: Partial<Parameters<Services['thread']['create']>[1]> = {}) =>
  s.thread.create(ALICE, { board: NEWS, title, author: '名無し', body: 'x', attachmentIDs: [], ...fields });
const newThread = async (title: string, fields: Parameters<typeof create>[1] = {}): Promise<ThreadID> => (await create(title, fields))._unsafeUnwrap().value.thread.id;
const from = (threadID: ThreadID, no: PostNo = one) => ({ branchFrom: { threadID, no } });
const originOf = async (threadID: ThreadID) => (await s.thread.get(threadID))._unsafeUnwrap().branchedFrom;
const branchesOf = async (threadID: ThreadID, no: PostNo = one) => {
  const { state } = (await s.post.get(threadID, no))._unsafeUnwrap();
  return state.kind === 'visible' && state.branches !== undefined ? { titles: state.branches.threads.map(({ title, board }) => `${board}/${title}`), more: state.branches.more } : undefined;
};
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const counts = () => Promise.all(['threads', 'posts', 'thread_branches'].map(count));

/** The source posts the open pages were told to read again since the last call, once the work after the responses is done. */
const relinked = async () => {
  await Promise.all(deferred.splice(0));
  return signals.splice(0).flatMap((signal) => (signal.kind === 'postRelinked' ? [`${signal.threadID}/${signal.no}`] : []));
};

beforeEach(async () => {
  await resetDB();
  await relinked();
  s = makeServices(testEnv, ctx);
  await s.board.create(ALICE, { slug: NEWS, title: 'News', description: '' });
  await s.board.create(ALICE, { slug: DEV, title: 'Dev', description: '' });
});

describe('a thread that leaves a post', () => {
  it('links both sides, across boards, and writes nothing in the source thread', async () => {
    const source = await newThread('元');
    const branch = await newThread('先', { board: DEV, ...from(source) });

    expect(await originOf(branch)).toEqual({ threadID: source, no: 1, board: NEWS, title: '元' });
    expect(await branchesOf(source)).toEqual({ titles: ['dev/先'], more: 0 });
    expect([await originOf(source), await branchesOf(branch)]).toEqual([undefined, undefined]);
    expect((await s.thread.get(source))._unsafeUnwrap().postCount).toBe(1);
  });

  it('writes everything else of its first post too', async () => {
    const source = await newThread('元', { author: 'a#a-long-secret', question: true });
    await seedAttachment(A1, { by: ALICE, createdAt: Date.now() });
    await newThread('先', { ...from(source), author: 'b#b-long-secret', question: true, attachmentIDs: [A1 as never] });

    expect(await Promise.all(['thread_branches', 'post_questions', 'post_attachments'].map(count))).toEqual([1, 2, 1]);
  });

  it('shows the five newest and counts the others', async () => {
    const source = await newThread('元');
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await newThread(`先${n}`, from(source));
    expect(await branchesOf(source)).toEqual({ titles: [7, 6, 5, 4, 3].map((n) => `news/先${n}`), more: 2 });
  });

  it('may leave a full or an archived thread', async () => {
    const source = await newThread('元');
    await env.DB.prepare('UPDATE threads SET post_count = 1000, is_archived = 1 WHERE id = ?1').bind(source).run();
    expect((await create('先', from(source))).isOk()).toBe(true);
  });

  it('answers a resend with the first thread, even when the source is gone by then', async () => {
    const source = await newThread('元');
    const fields = { ...from(source), idempotencyKey: 'k' as IdempotencyKey };
    const first = await newThread('先', fields);
    await s.moderation.deleteThread(ALICE, { threadID: source, reason: 'x' });

    expect((await create('先', fields)).map(({ kind, value }) => [kind, value.thread.id])._unsafeUnwrap()).toEqual(['duplicate', first]);
    expect(await counts()).toEqual([2, 2, 1]);
  });

  it('makes one thread and one link of two attempts at once', async () => {
    const source = await newThread('元');
    const fields = { ...from(source), idempotencyKey: 'k' as IdempotencyKey };
    const kinds = (await Promise.all([create('先', fields), create('先', fields)])).map((outcome) => outcome._unsafeUnwrap().kind);

    expect(kinds.toSorted()).toEqual(['created', 'duplicate']);
    expect(await counts()).toEqual([2, 2, 1]);
  });

  it.each([
    ['a post that does not exist', async () => undefined, 9 as PostNo, 'does not exist'],
    ['a deleted post', async (source: ThreadID) => s.moderation.deletePost(ALICE, { threadID: source, no: one, reason: 'x' }), one, 'was deleted'],
    ['a deleted thread', async (source: ThreadID) => s.moderation.deleteThread(ALICE, { threadID: source, reason: 'x' }), one, 'was deleted'],
  ])('is refused with nothing written for %s', async (_name, spoil, no, reason) => {
    const source = await newThread('元');
    await spoil(source);

    const error = (await create('先', from(source, no)))._unsafeUnwrapErr();

    expect(error).toMatchObject({ code: 'VALIDATION_FAILED', issues: [{ path: 'branch_from', message: expect.stringContaining(reason) }] });
    expect(await counts()).toEqual([1, 1, 0]);
  });
});

describe('the link later', () => {
  it('follows a move of either thread', async () => {
    const source = await newThread('元');
    const branch = await newThread('先', from(source));
    await s.moderation.moveThread(ALICE, { threadID: source, board: DEV, reason: 'x' });
    await s.moderation.moveThread(ALICE, { threadID: branch, board: DEV, reason: 'x' });

    expect((await originOf(branch))?.board).toBe(DEV);
    expect(await branchesOf(source)).toEqual({ titles: ['dev/先'], more: 0 });
  });

  it('is gone from the other side once a thread is deleted', async () => {
    const source = await newThread('元');
    const branch = await newThread('先', from(source));
    const second = await newThread('先2', from(source));
    await s.moderation.deleteThread(ALICE, { threadID: second, reason: 'x' });
    expect(await branchesOf(source)).toEqual({ titles: ['news/先'], more: 0 });
    await s.moderation.deleteThread(ALICE, { threadID: source, reason: 'x' });
    expect(await originOf(branch)).toBeUndefined();
  });

  it('is on neither side of a published thread', async () => {
    const source = await newThread('himitsu-source');
    const middle = await newThread('公開', from(source));
    const branch = await newThread('himitsu-branch', from(middle));
    const url = (await s.share.publish(middle, ALICE))._unsafeUnwrap().url;

    const bodies = await Promise.all(['/api/posts', '/api/posts/1', '/api/posts/1/chunk'].map(async (path) => (await fetch(new Request(`${url}${path}`), testEnv, ctx)).text()));

    expect(await branchesOf(middle)).toBeDefined();
    expect(bodies[0]).toContain('公開');
    for (const hidden of ['himitsu', source, branch, 'branch']) expect(bodies.join()).not.toContain(hidden);
  });
});

describe('the open pages of the source thread', () => {
  it.each<[name: string, change: (branch: ThreadID) => Promise<unknown>]>([
    ['deleted', async (threadID) => s.moderation.deleteThread(ALICE, { threadID, reason: 'x' })],
    ['deleted with its board', async () => s.moderation.deleteBoard(ALICE, { board: DEV, reason: 'x' })],
    ['moved', async (threadID) => s.moderation.moveThread(ALICE, { threadID, board: NEWS, reason: 'x' })],
  ])('read the post again when the branch is %s', async (_name, change) => {
    const source = await newThread('元');
    const branch = await newThread('先', { board: DEV, ...from(source) });
    await relinked();

    await change(branch);

    expect(await relinked()).toEqual([`${source}/1`]);
  });

  it('read it again when the Cron finishes a deletion that ended before its signals', async () => {
    const source = await newThread('元');
    const branch = await newThread('先', { board: DEV, ...from(source) });
    await relinked();
    await env.DB.prepare('UPDATE threads SET deleted_at = ?2 WHERE id = ?1').bind(branch, Date.now()).run();

    (await s.attachment.sweepExpired(Date.now()))._unsafeUnwrap();

    expect(await relinked()).toEqual([`${source}/1`]);
  });
});
