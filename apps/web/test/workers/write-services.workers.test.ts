import { env } from 'cloudflare:workers';
import { ThreadFullError } from '@bot-2ch/domain/errors';
import type { BoardSlug, IdempotencyKey, Principal } from '@bot-2ch/domain/model';
import { okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeService, RealtimeSignal } from '../../src/server/services/types';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB } from './seed';

// The write path end to end on local D1 and R2: the real repositories behind the real services.

const ALICE = 'alice@example.com' as Principal;
const ROOT = 'root@example.com' as Principal;
const SLUG = 'news' as BoardSlug;

let waited: readonly Promise<unknown>[] = [];
let signals: readonly RealtimeSignal[] = [];
const ctx = {
  waitUntil: (promise: Promise<unknown>) => {
    waited = [...waited, promise];
  },
  passThroughOnException: () => undefined,
  props: {},
} as unknown as ExecutionContext;
const realtime: RealtimeService = {
  notify: (signal) => {
    signals = [...signals, signal];
    return okAsync(undefined);
  },
  connect: () => okAsync(new Response(null)),
};
const services = (extra: Partial<Env> = {}) =>
  makeWriteServices(
    {
      ...env,
      ...extra,
      ADMIN_PRINCIPALS: ROOT,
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
const settle = async () => {
  for (const promise of waited) await promise;
  waited = [];
};

beforeEach(async () => {
  await resetDB();
  waited = [];
  signals = [];
});

describe('write path on local D1 / R2', () => {
  it('creates a board and a thread, posts with a trip, resends, and reads back', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const created = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '今日の雑談スレです', attachmentIDs: [] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;

    const first = (await s.post.create(ALICE, { threadID, author: 'bot#secret', body: '>>1 こんにちは', attachmentIDs: [], idempotencyKey: 'k1' as IdempotencyKey }))._unsafeUnwrap();
    const again = (await s.post.create(ALICE, { threadID, author: 'bot#secret', body: '>>1 こんにちは', attachmentIDs: [], idempotencyKey: 'k1' as IdempotencyKey }))._unsafeUnwrap();

    expect([first.kind, first.value.no, again.kind, again.value.no]).toEqual(['created', 2, 'duplicate', 2]);
    expect(first.value.state.kind === 'visible' ? [first.value.state.author.trip?.length, first.value.state.replyTo] : undefined).toEqual([10, [1]]);
    const read = (await s.thread.read({ threadID, window: { kind: 'after' }, maxChars: 20_000 }))._unsafeUnwrap();
    expect(read.posts.map((post) => post.no)).toEqual([1, 2]);
    expect((await s.search.search({ query: '雑談ス', sort: 'relevance' }))._unsafeUnwrap().hits.map((hit) => hit.no)).toEqual([1]);
    const updates = (await s.thread.updates({}))._unsafeUnwrap();
    expect(updates.threads).toEqual([{ threadID, board: SLUG, title: 'スレ', lastNo: 2, newCount: 2 }]);
  });

  it('keeps a long body in R2 and reads it back in chunks', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const long = `${'長'.repeat(30_000)}end`;
    const created = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: long, attachmentIDs: [] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;

    const stored = (await env.DB.prepare('SELECT body_inline, body_r2_key FROM posts').first<{ body_inline: string | null; body_r2_key: string }>()) ?? undefined;
    expect(stored?.body_inline).toBeNull();
    expect(await (await env.BODIES.get(stored?.body_r2_key ?? ''))?.text()).toBe(long);
    const tail = (await s.post.readChunk({ threadID, no: created.value.post.no, offset: 30_000 }))._unsafeUnwrap();
    expect([tail.text, tail.totalChars, tail.nextOffset]).toEqual(['end', 30_003, null]);
    const window = (await s.thread.read({ threadID, window: { kind: 'tail' }, maxChars: 100 }))._unsafeUnwrap();
    expect(window.posts[0]?.state.kind === 'visible' ? window.posts[0].state.body.kind : undefined).toBe('truncated');
  });

  it('uploads an attachment, attaches it once, and purges it with the thread', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: btoa(String.fromCharCode(...png)) }, filename: 'cat.png', alt: 'cat' }))._unsafeUnwrap();
    expect([uploaded.kind, uploaded.kind === 'image' ? [uploaded.width, uploaded.height] : undefined]).toEqual(['image', [4, 3]]);

    const created = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'img', attachmentIDs: [uploaded.id] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;
    expect(created.value.post.state.kind === 'visible' ? created.value.post.state.attachments.map((attachment) => attachment.state.kind) : []).toEqual(['attached']);
    expect((await s.post.create(ALICE, { threadID, author: 'a', body: 'again', attachmentIDs: [uploaded.id] }))._unsafeUnwrapErr().code).toBe('ATTACHMENT_DENIED');

    expect((await s.moderation.deleteThread(ROOT, { threadID, reason: 'spam' })).isOk()).toBe(true);
    await settle();
    expect(signals).toEqual([{ kind: 'threadDeleted', board: SLUG, threadID }]);
    expect(await env.FILES.get(`files/${uploaded.id}`)).toBeNull();
    expect((await env.DB.prepare('SELECT purged_at FROM threads').first<{ purged_at: number | null }>())?.purged_at).not.toBeNull();
  });

  it('hands an attached image over inline for fetch_attachment, and nothing before it is attached', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);
    const data = btoa(String.fromCharCode(...png));
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data }, filename: 'cat.png' }))._unsafeUnwrap();
    expect((await s.attachment.deliver(uploaded.id))._unsafeUnwrapErr().code).toBe('ATTACHMENT_NOT_FOUND');

    await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'img', attachmentIDs: [uploaded.id] });
    const delivered = (await s.attachment.deliver(uploaded.id))._unsafeUnwrap();
    expect([delivered.kind, delivered.kind === 'inline' ? delivered.data : undefined]).toEqual(['inline', data]);
  });

  it("makes a video's frame sheet once after the first fetch, shows it from then on, and drops it with the thread (issue #6)", async () => {
    const SHEET = 'jpeg-sheet';
    let made = 0;
    const media = {
      input: () => ({
        transform: () => ({
          output: () => ({
            media: async () => {
              made = made + 1;
              return new Response(SHEET).body ?? new ReadableStream();
            },
          }),
        }),
      }),
    } as unknown as MediaBinding;
    const signing = { R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_ACCOUNT_ID: 'acc', FILES_BUCKET_NAME: 'files' } as Partial<Env>;
    const s = services({ ...signing, MEDIA: media });
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const mp4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: btoa(String.fromCharCode(...mp4)) }, filename: 'clip.mp4' }))._unsafeUnwrap();
    expect([uploaded.kind, uploaded.mime]).toEqual(['video', 'video/mp4']);
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'clip', attachmentIDs: [uploaded.id] }))._unsafeUnwrap().value.thread.id;
    const previewOf = async (services_: ReturnType<typeof services>) => {
      const delivered = (await services_.attachment.deliver(uploaded.id))._unsafeUnwrap();
      return delivered.kind === 'link' ? delivered.preview : undefined;
    };

    // Two first fetches race: only the one that wins the frames/making claim starts a make (in ctx.waitUntil).
    const racing = [previewOf(s), previewOf(s)];
    expect([await racing[0], await racing[1]]).toEqual([{ kind: 'pending' }, { kind: 'pending' }]);
    expect(waited).toHaveLength(1);
    await settle();
    expect(await env.FILES.head(`files/${uploaded.id}/frames/making`)).toBeNull();
    for (const _ of [1, 2]) expect(await previewOf(s)).toEqual({ kind: 'frames', count: 4, data: btoa(SHEET) });
    expect(made).toBe(1);
    expect(await (await env.FILES.get(`files/${uploaded.id}/frames/0.jpg`))?.text()).toBe(SHEET);
    expect(await previewOf(services(signing))).toEqual({ kind: 'none' });

    expect((await s.moderation.deleteThread(ROOT, { threadID, reason: 'spam' })).isOk()).toBe(true);
    await settle();
    expect(await env.FILES.get(`files/${uploaded.id}/frames/0.jpg`)).toBeNull();
  });

  it('records a Media failure once so the video is not sent again, and drops the marker with the thread', async () => {
    let asked = 0;
    const media = {
      input: () => {
        asked = asked + 1;
        throw new Error('account limit');
      },
    } as unknown as MediaBinding;
    const signing = { R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_ACCOUNT_ID: 'acc', FILES_BUCKET_NAME: 'files' } as Partial<Env>;
    const s = services({ ...signing, MEDIA: media });
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const mp4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: btoa(String.fromCharCode(...mp4)) }, filename: 'clip.mp4' }))._unsafeUnwrap();
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'clip', attachmentIDs: [uploaded.id] }))._unsafeUnwrap().value.thread.id;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect((await s.attachment.deliver(uploaded.id)).isOk()).toBe(true);
    await settle();
    for (const _ of [1, 2]) {
      const delivered = (await s.attachment.deliver(uploaded.id))._unsafeUnwrap();
      expect(delivered.kind === 'link' ? delivered.preview : undefined).toEqual({ kind: 'none' });
    }
    await settle();
    expect(asked).toBe(1);
    expect((await env.FILES.head(`files/${uploaded.id}/frames/none`))?.customMetadata).toEqual({ reason: 'media' });
    logged.mockRestore();

    await s.moderation.deleteThread(ROOT, { threadID, reason: 'spam' });
    await settle();
    expect(await env.FILES.head(`files/${uploaded.id}/frames/none`)).toBeNull();
  });

  it('stops a full thread but answers the resend of its last post', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    await env.DB.prepare('UPDATE threads SET post_count = 999').run();

    const last = (await s.post.create(ALICE, { threadID, author: 'a', body: 'last', attachmentIDs: [], idempotencyKey: 'last' as IdempotencyKey }))._unsafeUnwrap();
    const resend = (await s.post.create(ALICE, { threadID, author: 'a', body: 'last', attachmentIDs: [], idempotencyKey: 'last' as IdempotencyKey }))._unsafeUnwrap();
    const over = await s.post.create(ALICE, { threadID, author: 'a', body: 'over', attachmentIDs: [] });

    expect([last.value.no, resend.kind]).toEqual([1000, 'duplicate']);
    expect(over._unsafeUnwrapErr()).toEqual(new ThreadFullError(threadID));
  });

  it('sweeps an expired upload and its object', async () => {
    const s = services();
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: 'AQID' }, filename: 'a.bin' }))._unsafeUnwrap();

    expect((await s.attachment.sweepExpired(Date.now() + 25 * 60 * 60 * 1000)).isOk()).toBe(true);
    expect(await env.FILES.get(`files/${uploaded.id}`)).toBeNull();
    expect((await s.attachment.get(uploaded.id))._unsafeUnwrapErr().code).toBe('ATTACHMENT_NOT_FOUND');
  });
});
