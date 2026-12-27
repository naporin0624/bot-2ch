import { env } from 'cloudflare:workers';
import type { BoardSlug, Post, PostNo, Principal, ThreadID } from '@bot-2ch/domain/model';
import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { shareURLSchema } from '@bot-2ch/domain/share-token';
import { errAsync, okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { createHostDispatch } from '../../src/server/dispatch-host';
import { fakeExecutionContext } from '../../src/server/env.fixture';
import { createOGImageCache } from '../../src/server/repositories/og-cache';
import { cacheKeyOf } from '../../src/server/services/og-image/cache-key';
import type { MakeServices, RealtimeService } from '../../src/server/services/types';
import { createShareApp } from '../../src/server/share-app';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB } from './seed';

// The share host end to end: publish with the real services on local D1, read through the host dispatcher, revoke.

const ALICE = 'alice@example.com' as Principal;
const ADMIN = 'admin@example.com' as Principal;
const SLUG = 'news' as BoardSlug;
const SHARE_HOST = 'share.example.test';

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
const realtime: RealtimeService = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };

const shareEnv = {
  ...env,
  ENVIRONMENT: 'production',
  SHARE_HOST,
  TRIP_PEPPER: 'test-pepper',
  ADMIN_PRINCIPALS: 'admin@example.com',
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

const get = async (url: string) => fetch(new Request(url), shareEnv, ctx);

beforeEach(async () => {
  await resetDB();
});

describe('the share host on local D1', () => {
  it('serves the published thread’s posts, and the same 404 as an unknown token once revoked', async () => {
    const s = makeServices(shareEnv, ctx);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '公開するスレ', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    await s.post.create(ALICE, { threadID, author: '名無し', body: '二つめ', attachmentIDs: [] });
    const url = (await s.share.publish(threadID, ALICE))._unsafeUnwrap().url;

    const res = await get(`${url}/api/posts?limit=50&max_chars=20000`);
    const body: { readonly thread: { readonly id: string }; readonly posts: readonly { readonly no: number }[] } = await res.json();

    expect([res.status, res.headers.get('x-robots-tag'), body.thread.id, body.posts.map((post) => post.no)]).toEqual([200, 'noindex, nofollow', threadID, [1, 2]]);
    // What read_thread adds for bots about a post 1 it left out stays there.
    const later: object = await (await get(`${url}/api/posts?after=1`)).json();
    expect(Object.keys(later).toSorted()).toEqual(['nextAfterNo', 'nextBeforeNo', 'posts', 'thread']);
    expect(JSON.stringify(later)).not.toContain('公開するスレ');
    expect((await get(`https://bbs.example.test/api/threads/${threadID}/posts`)).status).toBe(401);

    // The deletions of the main host do not exist here, and there they need a signed-in admin.
    const deletion = { method: 'DELETE', headers: { origin: `https://${SHARE_HOST}`, 'x-bot2ch-csrf': '1', 'content-type': 'application/json' }, body: '{"reason":"x"}' };
    const erase = async (target: string) => (await fetch(new Request(target, deletion), shareEnv, ctx)).status;
    expect(await erase(`https://${SHARE_HOST}/api/threads/${threadID}`)).toBe(404);
    expect(await erase(`https://${SHARE_HOST}/api/threads/${threadID}/posts/1`)).toBe(404);
    expect(await erase(`${url}/api/posts/1`)).toBe(404);
    expect(await erase(`https://bbs.example.test/api/threads/${threadID}`)).toBe(401);
    expect((await s.thread.get(threadID)).isOk()).toBe(true);

    await s.share.revoke(threadID, shareURLSchema.parse(url), ALICE);
    const revoked = await get(`${url}/api/posts`);
    const unknown = await get(`https://${SHARE_HOST}/s/${'A'.repeat(43)}/api/posts`);

    expect([revoked.status, await revoked.text()]).toEqual([404, await unknown.text()]);
  });

  it('says nothing about the digest of the thread: only its posts were agreed to be public', async () => {
    const s = makeServices(shareEnv, ctx);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '本文', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    const written = await s.threadDigest.write(ALICE, { threadID, author: 'bot#sentinel-secret', body: 'うちわの要約 >>1', coversTo: 1 as PostNo, replaces: 0 });
    const url = (await s.share.publish(threadID, ALICE))._unsafeUnwrap().url;

    const answers = await Promise.all([url, `${url}/api/posts`, `${url}/api/posts/1`].map(async (path) => (await get(path)).text()));

    expect(written._unsafeUnwrap().version).toBe(1);
    expect(answers[1]).toContain('本文');
    expect(answers.join()).not.toMatch(/うちわ|digest/i);
  });

  it('refuses a banned principal’s publish and revoke', async () => {
    const s = makeServices(shareEnv, ctx);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const { thread } = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '本文', attachmentIDs: [] }))._unsafeUnwrap().value;
    const banned = 'mallory@example.com' as Principal;
    await s.moderation.banPrincipal(ADMIN, { principal: banned, reason: 'spam' });

    expect((await s.share.publish(thread.id, banned))._unsafeUnwrapErr().code).toBe('PRINCIPAL_BANNED');
    expect((await s.share.status(thread.id))._unsafeUnwrap()).toBeNull();

    const { url } = (await s.share.publish(thread.id, ALICE))._unsafeUnwrap();
    expect((await s.share.revoke(thread.id, shareURLSchema.parse(url), banned))._unsafeUnwrapErr().code).toBe('PRINCIPAL_BANNED');
    expect((await get(`${url}/api/posts`)).status).toBe(200);
  });

  it('shows a deleted post as deleted without the reason, which stays behind Access', async () => {
    const s = makeServices(shareEnv, ctx);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '一つめ', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    const { no } = (await s.post.create(ALICE, { threadID, author: '名無し', body: '二つめ', attachmentIDs: [] }))._unsafeUnwrap().value;
    const url = (await s.share.publish(threadID, ALICE))._unsafeUnwrap().url;
    const admin = makeServices({ ...shareEnv, ADMIN_PRINCIPALS: ALICE } as Env, ctx);
    (await admin.moderation.deletePost(ALICE, { threadID, no, reason: 'ひみつの理由' }))._unsafeUnwrap();

    const answers = await Promise.all([`${url}/api/posts`, `${url}/api/posts/${no}`, `${url}/api/posts/${no}/chunk`].map(async (path) => (await get(path)).text()));

    expect(answers.map((body) => /ひみつ|reason/.test(body))).toEqual([false, false, false]);
    expect(answers[1]).toContain('"kind":"deleted"');
    expect((await s.post.get(threadID, no))._unsafeUnwrap().state).toMatchObject({ kind: 'deleted', reason: 'ひみつの理由' });
  });

  it('exposes a correction only as the numbers of live posts of the shared thread', async () => {
    const s = makeServices(shareEnv, ctx);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const author = 'bot#sentinel-secret';
    const open = async (title: string) => (await s.thread.create(ALICE, { board: SLUG, title, author, body: `${title} 1`, attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    const [threadID, privateID] = [await open('公開'), await open('非公開')];
    const correct = async (id: ThreadID, ...nos: readonly number[]) =>
      (await s.post.create(ALICE, { threadID: id, author, body: '訂正', attachmentIDs: [], corrects: nos.map((n) => n as PostNo) }))._unsafeUnwrap().value.no;
    expect([await correct(threadID, 1), await correct(threadID, 1, 2)]).toEqual([2, 3]);
    expect([await correct(privateID, 1), await correct(privateID, 1), await correct(privateID, 1, 3)]).toEqual([2, 3, 4]);
    await env.DB.prepare("UPDATE posts SET deleted_at = 5, deleted_reason = 'spam' WHERE thread_id = ?1 AND no = 2").bind(threadID).run();
    const { url } = (await s.share.publish(threadID, ALICE))._unsafeUnwrap();
    const json = async (path: string): Promise<unknown> => (await get(`${url}/api/posts${path}`)).json();

    const page = (await json('')) as { readonly posts: readonly Post[] };
    const live = { kind: 'visible', correctedBy: [3] };

    expect(page.posts.map((post) => post.state)).toMatchObject([live, { kind: 'deleted' }, { kind: 'visible', correctedBy: [] }]);
    expect(page.posts[1]?.state).toEqual({ kind: 'deleted', deletedAt: 5 });
    expect(await json('/1')).toMatchObject({ state: live });
    expect(await json('/1/chunk')).toMatchObject({ correctedBy: [3] });
  });

  it('draws the published thread’s link preview, and answers 404 once revoked although the image is cached', async () => {
    const caching = fakeExecutionContext();
    const s = makeServices(shareEnv, ctx);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const { thread } = (await s.thread.create(ALICE, { board: SLUG, title: '公開するスレ', author: '名無し', body: '本文', attachmentIDs: [] }))._unsafeUnwrap().value;
    const { url } = (await s.share.publish(thread.id, ALICE))._unsafeUnwrap();
    const image = `${url}/og.png`;

    const res = await fetch(new Request(image), shareEnv, caching);
    const png = new Uint8Array(await res.arrayBuffer());
    for (const promise of caching.waited()) await promise;

    expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([200, 'image/png', 'private, max-age=300']);
    const key = await cacheKeyOf({ title: thread.title, board: SLUG, postCount: 1 });
    expect((await createOGImageCache(async () => caches.open('og-image')).get(key))._unsafeUnwrap()).toEqual(png);

    await s.share.revoke(thread.id, shareURLSchema.parse(url), ALICE);
    expect((await get(image)).status).toBe(404);
  });
});
